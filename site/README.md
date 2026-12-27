# Website

A static site: homepage, features, download and docs. The docs pages are built from the Markdown guides in this repository, so edit those files.

```sh
npm ci
npm run release-files                      # downloads the release with gh, for the download page
npm test                                   # builds site/dist, then checks links, pictures and page titles
python3 -m http.server -d dist 8080        # preview
```

`shots.mjs` takes the pictures again from the real extension, command and editors with a simulated instance. `emacs-shots.mjs` does the same for the browser and the Emacs slider. `example.mjs` is the record that all of them show. Set `NOWSYNC_SHOT_WORKSPACE` to a folder with a tidy name, because the pictures show it. Convert their PNG files to WebP afterwards. Its first lines list what it needs.

The homepage has a working imitation of Neovim with the plugin beside a pretend instance: `demo.js` is its logic, with the button for the next step, and `terminal.js` shows it. It contacts nothing. When a message of the plugin changes, change it there too. A test keeps the code of the page below 30 kB compressed.

Links are relative, so `dist` works on any static host. The repository is private, so the site carries the release files itself and never links to GitHub. To publish on Cloudflare Pages:

```sh
npx wrangler login
npx wrangler pages deploy dist --project-name nowsync --branch main
```
