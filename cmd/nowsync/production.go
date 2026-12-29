package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/mattn/go-isatty"
	"github.com/sainishwanth/NowSync/internal/client"
	"github.com/sainishwanth/NowSync/internal/config"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

// keyboard returns what a person types, and whether it is a person.
var keyboard = func() (io.Reader, bool) { return os.Stdin, isatty.IsTerminal(os.Stdin.Fd()) }

// personal instances never count as production. The extension has the same rule.
var personal = regexp.MustCompile(`^https://dev[0-9]{5,}\.service-now\.com$`)

// marked is what every review of such a push says.
func marked(date string) string {
	return "NowSync treats this instance as production. You marked it as not production on " + date + "."
}

// pushable refuses a review of production without the user's statement, whatever else it says.
func pushable(r p.EditReviewResult) bool { return !r.Production || r.NotProductionSince != nil }

// treated is the decision that a review makes too. It is known only when a browser could
// ask the instance just now.
func treated(found p.ServiceInspectResult, origin string) (production, known bool) {
	var answers []p.InstanceInfo
	for _, b := range found.Browsers {
		answers = append(answers, b.Instances...)
	}
	return p.Production(answers, origin)
}

// notProduction stores or removes the user's statement that one instance is not production.
func (a app) notProduction() int {
	origin := a.args[0]
	if !config.Instance.MatchString(origin) {
		fmt.Fprintln(a.stderr, "Invalid instance origin")
		return 2
	}
	c, e := config.Load(a.places.Config)
	if e != nil {
		return a.fail(e, 1)
	}
	at, known := c.NotProduction[origin]
	if a.remove {
		if !known {
			return a.print(nil, origin+" was not marked. Nothing was changed.")
		}
		if _, e = config.Update(a.places.Config, func(c *config.Config) error { c.Unmark(origin); return nil }); e != nil {
			return a.fail(e, 1)
		}
		return a.print(nil, "Mark removed for "+origin+". Whether push is enabled is unchanged. While NowSync treats it as production, nothing is pushed to it.")
	}
	if known {
		return a.print(nil, origin+" is already marked as not production, on "+at.Date()+". Nothing was changed.")
	}
	if personal.MatchString(origin) {
		return a.print(nil, origin+" is a personal developer instance. NowSync never treats it as production. Nothing was stored.")
	}
	refuse := func(why string, code int) int { return a.fail(errors.New(why+" Nothing was changed."), code) }
	typed, person := keyboard()
	if !person || !terminal(a.stderr) {
		return refuse("This needs a terminal, because you have to read the question and type the answer yourself.", 9)
	}
	ctx := context.Background()
	service, e := client.Connect(ctx)
	if e != nil {
		return a.failed(e)
	}
	defer service.Close()
	if !service.KnowsNotProduction() {
		return refuse("The running service is older than this program and does not know this setting. Run nowsync stop and try again.", 5)
	}
	found, e := service.Inspect(ctx)
	if e != nil {
		return a.failed(e)
	}
	production, known := treated(found, origin)
	if !known {
		return refuse("NowSync cannot ask "+origin+" now, because no browser is connected and signed in to it. Open it in your browser, connect it with the NowSync extension and try again.", 9)
	}
	if !production {
		return a.print(nil, "NowSync does not currently treat "+origin+" as production. Nothing was stored.")
	}
	next := "Pushes to it become possible after you also run: nowsync push enable " + origin
	enabled := c.Push[origin].Enabled
	if enabled {
		next = "Pushes to it become possible at once, because push is already enabled for it."
	}
	host := strings.TrimPrefix(origin, "https://")
	if _, e = fmt.Fprintf(a.stderr, `NowSync treats %[1]s as production and does not push to it.
Mark it only if you know that it is a development or test instance, such as a clone.

- %[2]s
- A push changes the instance for everyone who works on it.
- The mark is stored on this computer, for this instance only. It stays until you remove it:
  nowsync push not-production %[1]s --remove

Type the full host name of the instance to mark it: `, origin, next); e != nil {
		return 9
	}
	answer, e := bufio.NewReader(typed).ReadString('\n')
	if e != nil || strings.TrimSpace(answer) != host {
		return refuse("That is not the host name.", 9)
	}
	code := 1
	c, e = config.Update(a.places.Config, func(c *config.Config) error {
		// The answer was for the settings that the question described.
		if c.Push[origin].Enabled != enabled || c.NotProduction[origin] != "" {
			code = 9
			return errors.New("The settings for " + origin + " changed while the question was open. Nothing was changed. Run the command again.")
		}
		c.Mark(origin, time.Now())
		return nil
	})
	if e != nil {
		return a.fail(e, code)
	}
	next = "Push is still off for it. To allow it: nowsync push enable " + origin
	if enabled {
		next = "Push is on for it."
	}
	return a.print(nil, origin+" is marked as not production on "+c.NotProduction[origin].Date()+".\n"+next)
}

// blockedByProduction asks a running service. Without an answer the review decides later.
func (a app) blockedByProduction(origin string, c config.Config) bool {
	if _, ok := c.NotProduction[origin]; ok {
		return false
	}
	ctx := context.Background()
	service, e := client.Probe(ctx)
	if e != nil {
		return false
	}
	defer service.Close()
	found, e := service.Inspect(ctx)
	production, _ := treated(found, origin)
	return e == nil && production
}
