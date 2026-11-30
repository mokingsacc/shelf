# Shelf for Chrome

1. Download `shelf-extension.zip` from the Shelf page ("Set it up" on Today) and unzip it.
2. In Chrome, open `chrome://extensions` and turn on Developer mode (top right).
3. Click "Load unpacked" and pick the unzipped `shelf-extension` folder.

Keep that folder: Chrome runs the extension from it.

On YouTube the extension hides the home page, Shorts, trending and suggested videos, and turns autoplay off; the hide list is `quiet.json`, and a newer one on Shelf's site (`yt-quiet.json`) is picked up every 6 hours. "Open Shelf instead of YouTube" in its menu sends YouTube to Shelf until you switch it back.
When the files in this folder change, the extension reloads itself within 5 minutes (no need to click reload in `chrome://extensions`).
