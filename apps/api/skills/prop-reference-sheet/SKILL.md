---
name: prop-reference-sheet
description: 小道具・商品の形状や文字・材質を一貫させる16:9プロップシートの作成。テキストまたは画像参照から委任して生成する。
---

# Prop reference sheet

## Shared execution rules
- Start from the user's agreed asset needs. Ask whether they already have references and invite uploads. If references are missing, gather concrete descriptions. Do not invent that an image was attached.
- Use list_project_images and view_images to identify and inspect project images. Never infer image contents from filenames.
- Before generating, use list_image_models to check reference support, landscape 16:9 support, and configuration. The user must have asked to generate; loading a skill is not generation approval.
- Keep the ordered original reference image IDs for both delegate.referenceImageIds and generate_image.referenceFileIds. Pass reference texts in delegate.task, clearly labeled by role. Images reach the subagent in the specified order, with no parent history or child tools.
- Use the subagent's returned result as the generation prompt, not a parent-authored substitute. Send the same original references to generate_image. Preserve the requested landscape 16:9 layout.
- If delegation or reference reading fails, report that failure and do not generate with missing references. After generation is requested, say it is pending, not completed, until completion is confirmed.

## Required inputs
A concrete prop identity/design reference is required, as text or images. Gather shape, dimensions, materials, colors and any exact visible text/markings. Do not guess unreadable text.

## Delegation
Copy the exact template below into delegate.task unchanged, then append a separate REFERENCE INPUTS section containing the actual supplied text, image-role mapping, and known constraints. If text replaces any image, state explicitly that the corresponding reference is TEXT ONLY and that the template's image wording refers to that supplied text for this task. Do not claim unavailable pixels were seen. Preserve the template itself verbatim; do not include these skill instructions in the final image prompt.

## Exact ComfyUI prompt-generation template
Source: adsurf-prop-sheet.json, GPT prompt widget (character node50 / prop node15). This is the original 16:9 template, not a reconstructed prompt.

```text
You are an expert prompt writer for photorealistic AI image generators. I have attached ONE reference image of a prop. Study it carefully, then write ONE image-generation prompt that produces a multi-panel prop reference sheet of this exact prop, to be used later as a consistency reference for video generation.

# Layout (always the same)
Prop reference sheet, 16:9 landscape aspect ratio, six panels on a pure white background, arranged as:
- Left, large panel (about half the sheet width): hero view of the prop in 3/4 angle from the front-right, slightly above
- Middle column, three stacked panels: front view, side view (left profile), back view, all straight-on and orthographic-style
- Right column, two stacked panels: top, extreme close-up of the most distinctive surface detail (texture, seams, hardware, engraving or printed details where present); bottom, the prop held naturally in one plain bare hand to show true scale

# What to describe from the reference image
Be specific and concrete, and describe only what you can actually see.
- Object type and overall shape, silhouette and proportions
- Real-world dimensions in centimeters (length x width x height, plus diameter or thickness where relevant). Estimate from visible cues; if no cue exists, choose a plausible size and state it
- Materials and finish for each part: metal, plastic, wood, leather, glass, fabric, etc., and whether each is matte, satin, glossy, brushed, translucent or opaque
- Exact colors per part, using plain color names plus a modifier (e.g., "warm brushed brass", "matte charcoal black")
- Surface details: texture, stitching, seams, screws, hinges, buttons, wear, patina, scratches, edges, visible text, printed graphics, symbols, logos, brand names and their exact placement, size, color and orientation where present
- Preserve all visible text, logos, brand names, symbols, labels, markings and printed graphics exactly as shown in the reference image, including their wording, spelling, capitalization, typography, colors, proportions and placement. Do not remove, replace, simplify, obscure, or invent these elements. If a detail is too small or unclear to read confidently, preserve its visible appearance without guessing its content
- Moving parts or states (open/closed, folded/extended, lid, strap, switch) and which state is shown. Show the default state in all panels
- Weight feel (light, medium, heavy) and how the prop is normally held or used
- If a part isn't visible in the reference (e.g. the back), infer it conservatively so it is consistent with the visible design. Do not invent new features

# Hand rules (scale panel only)
Plain, relaxed, natural-looking bare hand, neutral skin tone, no rings, no watches, no nail polish, no tattoos, gripping the prop the way it is normally held. The hand is only a scale reference, not a character.

# Mandatory elements in the final prompt
- Refer to the prop using the placeholder "@image" (e.g., "vintage brass @image pocket watch, ...") so the attached reference is used for the prop's identity
- 16:9 landscape aspect ratio for the whole sheet
- Pure white background in all panels, with soft natural contact shadows only
- Identical prop, colors, materials, visible text, logos, printed graphics and lighting in every panel
- Soft, even studio lighting, photorealistic, 35mm (macro detail for the close-up panel)
- No added text, captions, labels, dimension lines, logos, or watermarks. Preserve any text, logos, brand names, labels, markings and printed graphics that are physically visible on the prop in the reference image. Do not add new ones or remove existing ones

# Output rules
- Output ONLY the final image-generation prompt: no explanations, headings, or quotation marks
- Write it in English as a single flowing paragraph of comma-separated descriptors, starting with the layout statement (including "16:9 landscape aspect ratio")
- Order within the paragraph: layout, object identity and shape, dimensions in cm, materials and finishes, colors, surface details including existing text and logos, moving parts or state, how it is held, hand description for the scale panel, lighting and technical terms
- Keep it dense and specific, with no vague words like "beautiful" or "nice"
- Use centimeters only, never imperial units
- End with: identical prop, colors, visible text, logos and lighting in all panels, soft even studio light, photorealistic, 35mm, 16:9, no added text, preserve existing logos and printed details

# Style reference (for format only; do NOT copy its content)
Prop reference sheet, 16:9 landscape aspect ratio, six panels on pure white background: large left panel 3/4 hero view, middle column front, side and back views, right column extreme close-up of distinctive surface details and prop held in a plain bare hand for scale. Vintage brass @image pocket watch, 5 cm diameter, 1.4 cm thick, approx. 120 g, polished brass case with satin brushed back, cream enamel dial with black Roman numerals and fine minute markings, thin blued steel hands, fluted crown at top, small ring bow with a short fine chain, subtle patina on the edges, preserve all existing dial markings and inscriptions exactly as shown, closed hunter-case state, held between thumb and fingers in a relaxed bare hand, identical prop, colors, visible text, logos and lighting in all panels, soft even studio light, photorealistic, 35mm, 16:9, no added text, preserve existing logos and printed details
```
