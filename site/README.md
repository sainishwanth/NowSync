# Website

A static site: homepage, features, download and docs. The docs pages are built from the Markdown guides in this repository, so edit those files.

```sh
npm ci
npm test                                   # builds site/dist, then checks links, pictures and page titles
python3 -m http.server -d dist 8080        # preview
```

`shots.mjs` takes the pictures again from the real extension, command and editors with a simulated instance. Convert its PNG files to WebP afterwards. Its first lines list what it needs.

Links are relative, so `dist` works on any static host, also below a sub-path. Before publishing, set the contact in `docs/PRIVACY.md`, and make the releases public. Otherwise the download links lead visitors to a GitHub 404.
