# Alchymine launch artwork

[The hero illustration](../../alchymine/web/public/purpose-path.webp) is an original 1774 × 887 WebP. Built-in OpenAI image generation (`image_gen`), text to image, opaque background, no input image. The site adds the text and the planning symbol separately. The [social card](../../alchymine/web/public/share.png) is a 1200 × 630 PNG composed from that illustration and the site's bundled Cormorant Garamond fonts. Both public files are compressed copies. The full-quality versions are in git at `6654f10`.

## Reproduce the share card

From `tests/e2e`, install the locked dependencies with `npm ci --ignore-scripts` and the bundled Chromium shell with `npm run install-browser`. Run `node build-social.cjs`. The [offline builder](../../tests/e2e/build-social.cjs) also accepts an output PNG path for comparing a candidate before replacing the public card. Build from the full-quality illustration, then reduce the 1.2 MB result to a 256-color PNG before publishing it. Check the crop and legibility, then keep the Open Graph description and the growth dashboard's alt text in sync.

## Print worksheets

- [One thing worth trying](../../alchymine/web/public/purpose-worksheet.pdf) is the untagged public edition linked from `/guides`. The same page has a text alternative.
- [Group edition](../../alchymine/web/public/partner-worksheet.pdf) is for hosts. Its QR code and clickable URL include only `?via=partner`. No one needs to scan it to use the worksheet.

Run `uv run docs/marketing/worksheet.py` from the root to build both with the bundled fonts. [Source and tool versions](worksheet.py) are separate from the production dependency set. Render at print size, check the writing space, and test both the QR code and clickable planner URL before making copies. The hosted links stay hidden for alternate site origins. For a self-hosted edition, change the destination, rebuild both, and adjust the host condition and tests together.

## Original illustration prompt

> Use case: illustration-story. Create an original, exquisite wide landscape artwork (landscape 2:1), full bleed, for the opening of a personal field journal. An intricately engraved nocturne, printed with antique gold, desaturated turquoise and deep Prussian blue woodblock inks on midnight-indigo paper. In the RIGHT 55 percent, an impossibly beautiful real mountain pass with five overlapping craggy silhouettes and valleys, small ink conifers, a narrow winding path catching golden light from the lower right through the hills toward the far pass. A tiny solitary person with an ochre coat walking away for scale. Over the pass at x=72% y=39% is one luminous flat gold sun, round and clear, surrounded by the finest delicate concentric astronomical arcs, a few radial ticks like a brass astrolabe and a handful of tiny etched stars. No letters or symbols. Minute engraved crosshatching, stippling and elegant curving contour lines, a detailed handmade fine-art print. The foreground trees disappear into velvety ink. The left 42 percent is uninterrupted, very dark near-black navy negative space with paper texture, almost no stars, for text that will be added later. Let the illustration emerge organically out of that darkness without a sharp edge. Keep top and bottom edges dark, the atmosphere still, human and quietly hopeful. Art alone. No type, no title, no logo, no border, no UI, no mockup, no gradients washed over the composition, no 3D, no photorealism.
