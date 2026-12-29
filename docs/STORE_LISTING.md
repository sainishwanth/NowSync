# Chrome Web Store listing draft

Draft for the owner. NowSync 0.3.0 is a pre-release. These builds are unsigned. There is no published listing yet. NowSync is independent and is not affiliated with ServiceNow.

Do not submit until the TODO lines below are filled in. The privacy policy to link is `docs/PRIVACY.md` once the owner hosts it.

## Name

NowSync

## Short description

Open saved ServiceNow scripts in your own editor. Unsigned pre-release. Not affiliated with ServiceNow.

103 characters. The store limit is 132.

## Full description

NowSync opens a saved ServiceNow script in an editor on your computer. You stay signed in through the browser. NowSync does not ask you to create an OAuth application or to change the instance.

This is a pre-release build. It is unsigned. It does not update itself.

Find a script in the popup works without Connect. When you submit a search, it sends part of the name to your instance. It checks up to 16 supported tables two at a time without fetching script text. It names unfinished tables and warns when the total indicates hidden rows. After Connect, VS Code, Neovim and the CLI can request the same search through the local program. Search text and results, including names, IDs and scopes, pass through it without being saved or logged. Opening a field is a separate step that saves a local file.

NowSync is an independent project. It is not affiliated with ServiceNow, and it is not a ServiceNow product.

What you can do:

- Connect an instance from the toolbar. The site permission is that origin only, and only after you click Connect.
- Show saved fields on one connected classic form, filter them and copy names or values. A new record shows field names only. The panel hides known password fields. It closes when site access ends.
- Open a command palette on a connected instance with Alt+Shift+K. It runs the record actions, opens lists and the forms of supported tables, and searches scripts. The search is sent only when you choose it.
- Search update sets and switch scope and set on a connected instance. Undo checks that your selection has not changed. This picker is separate from record pushes.
- Open a supported field in Neovim, VS Code or Emacs, or save the file without starting an editor. Each widget field has its own file.
- Refresh the file. Local edits are kept.
- Compare the file with the instance.
- Push a writable field after a review, and only if you have turned push on for a `https://name.service-now.com` instance. NowSync does not push fields to an instance it treats as production, unless you state on your computer that this one instance is not production. Choose an in-progress update set that is not the default. If NowSync cannot verify that, it will not send the change. Saving a file does not push.
- Copy a record's sys_id, link, or encoded query, or open its table list. Those do not need the local program.

The signed-in page makes the requests. The session cookie and the user token stay in the page. Script text you open is sent only over the private connection between the browser and a program on your computer. A Script Include preview stays in the toolbar popup. It is not written to extension storage.

NowSync does not send telemetry. It does not send data to the author of NowSync. Opening the toolbar can request one saved Script Include from the `https://name.service-now.com` tab you have open, before you click Connect. After you connect, requests go to that origin. Connect is offered for a host ending in `.service-now.com`, and for any other `https` page that defines the session token `g_ck`. A wildcard is rejected. Push stays limited to a host of the form `https://name.service-now.com`.

Details of what is stored, how long it is kept, and how to delete it are in the privacy policy.

The extension does not run in incognito. It asks for Chrome 106 or newer.

## Single purpose

Open a saved ServiceNow script in an editor on your computer, using the browser tab you are already signed in to.

## Permission justifications

From `clients/browser/public/manifest.json`. Each line is what that permission is used for in this version.

activeTab. When you click the toolbar icon or press Alt+Shift+O or Alt+Shift+K, the extension looks at that tab: its URL, whether it is a ServiceNow form, and the table and sys_id. The Script Include preview and the copy commands use this. It is not a standing grant to every site. After you connect, later reads can use other open tabs on that origin. That uses the site permission below, not this permission.

alarms. After you connect an instance, the extension sets one alarm named `reconnect`, once a minute. If that origin is not registered with the local program, the alarm reads who is signed in on a tab that is already open, and then tries the local program again. That read is the user, update-set and scope preferences, the property `glide.installation.production`, and then the update set (including `is_default`) and scope. Browser startup, a dropped native host, and a finished load of a tab on that origin do that same read, and only when the origin is not registered. Registration is kept in memory, so a new start of the extension reads again. The alarm does not open a tab. It is removed when no instance is connected.

nativeMessaging. The extension talks to the local program through the native host `com.nowsync.host`. That connection stays on your computer. Field text crosses it on the way to a file, and back only when you push. The extension does not message any other host.

scripting. The extension runs a function in the page so the page itself can call the instance API with the session that is already there, and so it can read the form's table and sys_id. For connected origins only, it also registers two isolated content scripts at run time: one in every frame, to show field names and stored values on classic forms, and one in the top page only, for the command palette. It removes both on Disconnect. The page can see the keys typed in those boxes and the text selected in the fields panel. The session token is not returned to the extension.

storage. Local extension storage keeps the list of origins you connected, the chosen editor (`editor`), the double-click form fields toggle (`doubleClickFields`), and per-origin pinned and recent update sets (`updateSets`: `sys_id`, `name`, and `scope` only). Session storage keeps the origin you are about to grant, and, until the browser session ends, the tab id, record sys_id, and last open result (path and status, not the script text). Session storage also keeps the previous and resulting update sets (ID, name, scope ID and scope name) and whether the switch succeeded. Disconnect clears the last open result, pins, recent sets, Undo and any unverified-switch record for that origin. A push or a switch also stores a marker in session storage: the origin, the kind of write and the time, and for a switch the target set and scope IDs and the previous set and scope (IDs and names). A definite answer below 500 removes this marker; a 5xx answer of any size, a timeout or a lost tab keeps it. Otherwise it stops new pushes and switches on that origin for 120 seconds, or until a read shows the target of the switch. Disconnect does not remove it, because the write can still arrive. The marker of a switch can explain the current set for 10 minutes, so that the user can still go back. If a switch's writes got definite answers but the check afterwards failed, a separate session record keeps the target and previous pair without blocking writes. The next verified read, a new switch or Disconnect removes it. After 10 minutes the extension ignores the marker and the record. The next check, or the end of the session, removes them.

optional_host_permissions, `https://*/*`. This is not granted at install. Connect asks for one origin, `https://that-host/*`, and only if you accept the browser prompt. A wildcard origin is rejected and is never stored as an instance. The host does not have to be `service-now.com`: a page that defines `g_ck` can be connected. Later reads use a tab already open on that origin. They can see every open tab on that origin, not only the tab you invoked. That is not the browser history API. They do not open a new tab to call the API. Disconnect removes the permission.

The extension has no required host permission, no `tabs` permission beyond `activeTab`, and no `cookies`, `webRequest`, `history`, or `identity` permission.

## Data-use answers

Answers for the store privacy form, matched to this version. The owner must confirm them against the form's current wording before submitting. TODO if the form's labels differ.

Does the extension collect or use user data?

Yes, for its single purpose, on your computer and on a page you have open. That page may be a Script Include you have not connected, or an origin you have connected. It does not collect data for the developer. It does not sell data. It does not use data for advertising, analytics, credit, or lending.

Personally identifiable information. Yes, limited, for app functionality only. The extension reads the signed-in user's `sys_id` and display name (`name` or `user_name`) from that instance. The sys_id is stored in the local queue with the file and with jobs. A push job also stores the display name. This is not sent to the NowSync author. The instance already holds it.

Health information. No.

Financial and payment information. No.

Authentication information. Not collected and not stored. The page's existing session token is placed on requests to that same instance and is not returned to the extension. Cookies are not read. The browser attaches the session cookie because the request is same-origin. Nothing in this category is sent to the NowSync author.

Personal communications. No.

Location. No.

Web history. No. The extension does not read browser history. It looks at the tab you invoke it on. After you connect, it also looks at every open tab on that origin.

User activity. No product analytics. Job status stays in the local queue so a push can be finished or discarded. It is not uploaded as activity data.

Website content. Yes, for app functionality only. The field you open (script, HTML, XML, or CSS), plus the record name, scope, revision, and update-set name. Stored on your computer. Field text goes back only to that same instance when you push after review. The fields panel reads every field of the open record that the account may see, when the user opens or refreshes it. The panel shows these values in the page. They are not stored and not sent to the local program. The switcher reads sets and scopes. The text you type in its search box goes to the instance. A switch can send the scope ID, set name and set ID to the same instance. None of this goes to another site.

The local program keeps workspace files, field copies, job text, history and upgrade backups on your computer. Rejected and abandoned jobs do not expire. Export any text you need before discarding them. Disconnecting the extension does not delete these copies.

Is any of this sold or transferred to third parties? No. The only off-device recipient is the origin of a page you have open: the Script Include host you preview, or an origin you connected. Nothing is sent to the NowSync author.

Is any of it used for a purpose unrelated to the single purpose? No.

Is any of it used to determine creditworthiness or for lending? No.

Remote code. No. The extension runs the scripts in its own package. It does not download or eval code from the network.

## What the owner must still decide

- TODO: contact email for the store account and for the privacy policy.
- TODO: URL where `docs/PRIVACY.md` will be hosted. The store requires a privacy-policy URL.
- TODO: support URL, if the store asks for one.
- TODO: publisher name and whether it is a person or an organization.
- TODO: store category. Developer tools is the closest fit. Confirm before submitting.
- TODO: screenshots, promotional images, and the final icon set. The manifest points at icon files; this draft does not review the artwork.
- TODO: the extension id after publishing. The unpacked development id in this tree is `fkkjlbnipecgbggiglbjmjhidjjemmgp`. Confirm that the published item uses the same key before telling users to register the native host.
- TODO: confirm the data-use checkboxes against the live form, using the answers above.
- TODO: do not publish this pre-release until signing and the store review are decided. The builds in this tree are unsigned.
