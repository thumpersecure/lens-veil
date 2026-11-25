# Lens Veil

Privacy screen generator. Upload an image and get back a version buried under clutter that only reads through a coloured filter: tinted glasses, a gel, or a tinted screen.

**Use it:** https://thumpersecure.github.io/lens-veil/

## How to use

1. Choose an image (or drop / paste one). Pick *Text / screenshot* or *Photo*.
2. Pick the colour of the filter the reader will look through. Red is the default and hides best.
3. Save the PNG. Drag the on-page lens to check it first.

**Night** is a dark image that glows on a screen. **Day** is the white version for bright rooms and printing.

## How it works

A pixel is three lights: red, green and blue. A coloured filter lets some through and blocks the rest.

- The image goes into the channels the filter **passes**.
- Random letter-shaped clutter goes into the channels it **blocks**.

Without the filter the clutter dominates. Through it, the clutter is not there. Day mode is the exact inverse of Night mode.

| Filter | Passes | Hiding |
|---|---|---|
| Red | R | Strong |
| Blue | B | Strong |
| Magenta | R + B | Good |
| Green | G | Fair |
| Cyan | G + B | Weak |
| Amber | R + G | Weak |

The difference comes from brightness: green carries most of what the eye sees as brightness, so a filter that leaves green free for clutter hides well, and one that takes green for the image hides poorly.

## Limits

- This stops a glance over your shoulder. Anyone with a matching filter or an image editor can read it. It is not encryption.
- Send the PNG as a file. JPEG recompression stores colour at lower resolution and smears the channels together.

## Privacy

Everything runs in the browser tab. There is no server, no analytics and no third-party script or font. A Content-Security-Policy blocks the page from making any network request other than loading its own files.

## Files

- `index.html`, `style.css`: the page
- `app.js`: the generator (ink map, clutter layer, compose, lens preview)
- `boot.js`: restores the Night / Day choice before first paint
