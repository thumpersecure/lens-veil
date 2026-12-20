# Lens Veil

Privacy screen generator. Upload an image and get back a version buried under clutter that only reads through a coloured filter: tinted glasses, a gel, or a tinted screen.

**Use it:** https://thumpersecure.github.io/lens-veil/

## How to use

1. Choose an image (or drop / paste one), or type a note. Pick *Text / screenshot* or *Photo*.
2. Pick the colour of the filter the reader will look through. Red is the default and hides best.
3. Save the PNG. Drag the on-page lens to check it first.

**Portrait** treats the image as a photo on the blue filter, with an oval or circle lens.

No glasses? Pick **Veiled**, open a saved PNG, and read it through the on-screen filter.

**Night** is a dark image that glows on a screen. **Day** is the white version for bright rooms and printing.

## How it works

A pixel is three lights: red, green and blue. A coloured filter lets some through and blocks the rest.

- The image goes into the channels the filter **passes**.
- Random letter-shaped clutter goes into the channels it **blocks**.

Without the filter the clutter dominates. Through it, the clutter is not there. Day mode is the exact inverse of Night mode.

Two things keep the image from being traced bare:

- **Decoys.** Part of the clutter is drawn in the image's own colour, only dimmer, so "the red bits" are everywhere. Through the filter they are faint ghosts and the image reads on top.
- **Brightness masking.** Where the image adds light, the clutter under it is dimmed by the same amount, so the image does not glow.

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
- `tools/make_og.py`: builds `og-bluelight.png`, the link preview

## The link preview

`og-bluelight.png` is itself veiled, for blue-light glasses: it reads "Lens Veil, hide an image behind a colour filter" once blue is removed. Blue-blocking lenses pass red and green, so the title is in red+green and the clutter in blue. It needs yellow or amber tinted lenses; nearly clear "computer" lenses cut too little blue to change anything.
