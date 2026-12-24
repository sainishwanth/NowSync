package nativehost

import (
	"strings"

	win "golang.org/x/sys/windows/registry"
)

type currentUser struct{}

func userRegistry() registry { return currentUser{} }

func (currentUser) get(key string) (string, bool, error) {
	k, err := win.OpenKey(win.CURRENT_USER, key, win.QUERY_VALUE)
	if err == win.ErrNotExist {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	defer k.Close()
	value, _, err := k.GetStringValue("")
	if err == win.ErrNotExist {
		return "", false, nil
	}
	return value, err == nil, err
}

func (currentUser) set(key, value string) error {
	k, _, err := win.CreateKey(win.CURRENT_USER, key, win.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	return k.SetStringValue("", value)
}

func (currentUser) remove(key string) error {
	err := win.DeleteKey(win.CURRENT_USER, key)
	if err == win.ErrNotExist {
		err = nil
	}
	// Below the test prefix nothing else needs the empty parents. A key with
	// subkeys cannot be deleted, so other tests keep theirs.
	for strings.HasPrefix(key, `Software\NowSync\Test\`) {
		key = key[:strings.LastIndex(key, `\`)]
		if win.DeleteKey(win.CURRENT_USER, key) != nil {
			break
		}
	}
	return err
}

func (currentUser) exists(key string) bool {
	k, err := win.OpenKey(win.CURRENT_USER, key, win.QUERY_VALUE)
	if err != nil {
		return false
	}
	k.Close()
	return true
}
