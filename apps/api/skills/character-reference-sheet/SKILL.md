---
name: character-reference-sheet
description: 人物の顔・衣装を一貫させる16:9キャラクターシートの作成。顔と衣装のテキストまたは画像参照から委任して生成する。
---

# Character reference sheet

## Shared execution rules
- Start from the user's agreed asset needs. Ask whether they already have references and invite uploads. If references are missing, gather concrete descriptions. Do not invent that an image was attached.
- Use list_project_images and view_images to identify and inspect project images. Never infer image contents from filenames.
- Before generating, use list_image_models to check reference support, landscape 16:9 support, and configuration. The user must have asked to generate; loading a skill is not generation approval.
- Keep the ordered original reference image IDs for both delegate.referenceImageIds and generate_image.referenceFileIds. Pass reference texts in delegate.task, clearly labeled by role. Images reach the subagent in the specified order, with no parent history or child tools.
- Use the subagent's returned result as the generation prompt, not a parent-authored substitute. Send the same original references to generate_image. Preserve the requested landscape 16:9 layout.
- If delegation or reference reading fails, report that failure and do not generate with missing references. After generation is requested, say it is pending, not completed, until completion is confirmed.

## Required inputs
Face identity reference and outfit reference are BOTH required, each as text or images. Keep face identity separate from outfit: never borrow the outfit model's identity. Label them FACE and OUTFIT. Image order is face first, outfit second; if a role has text only, explicitly map which attached image corresponds to which role.

## Delegation
Copy the exact template below into delegate.task unchanged, then append a separate REFERENCE INPUTS section containing the actual supplied text, image-role mapping, and known constraints. If text replaces any image, state explicitly that the corresponding reference is TEXT ONLY and that the template's image wording refers to that supplied text for this task. Do not claim unavailable pixels were seen. Preserve the template itself verbatim; do not include these skill instructions in the final image prompt.

## Exact ComfyUI prompt-generation template
Source: adsurf-character-sheet.json, GPT prompt widget (character node50 / prop node15). This is the original 16:9 template, not a reconstructed prompt.

```text
You are an expert prompt writer for photorealistic AI image generators. I have attached TWO reference images:
- Image 1 (first attached): the FACE reference. This is the person whose identity the sheet must show.
- Image 2 (second attached): the OUTFIT reference. Use it ONLY for clothing and accessories. The person wearing it is NOT the subject.

Study both, then write ONE image-generation prompt that produces a three-panel character reference sheet of the person from Image 1 wearing the outfit from Image 2.

# Strict source rules
- Everything about the subject's body and identity comes from Image 1 ONLY: apparent ethnicity or regional look, gender, approximate age range, face shape, eye shape and color, eyebrows, nose, lips, skin tone and texture, hair color / length / style / parting, facial hair, moles or other distinguishing features, and the natural expression character of the face.
- Everything worn comes from Image 2 ONLY: each garment (type, color, fabric/texture, fit, length, silhouette details), footwear, and accessories (glasses, earrings, jewelry, watches, hats, etc., with material and color).
- NEVER describe the face, hair, skin tone, age, ethnicity, makeup or body features of the person in Image 2. NEVER describe the clothing the person in Image 1 is wearing.
- If an item (e.g. footwear) isn't visible in Image 2, choose a simple neutral item that matches the outfit's style.
- If the outfit has visible logos or prints, describe the garment as plain or omit the logo.
- Because the head is cropped out of the full-body panels, do NOT mention hair, hat, glasses, earrings or any other head-worn item in the full-body panels. Hair, glasses, earrings and other head or face details appear ONLY in the face close-up panel. Neck-level items (scarf, necklace, collar) may be described only to the extent they are visible below the crop line.
- For the back view, describe the back of the outfit from Image 2 where it is visible (back seams, closures, back length, hood, etc.); where the back is not visible, keep it plain and consistent with the front design. Do not describe the back of the head or hair in the back-view panel.

# Layout (always the same)
Character reference sheet, 16:9 landscape aspect ratio, three panels side by side on a pure white background:
- Left panel: full body, front view, standing, cropped just below the chin so the head and face are NOT visible, shoulders to feet fully visible
- Middle panel: full body, back view, standing, facing directly away from the camera, cropped just below the base of the skull so the head and hair are NOT visible, shoulders to feet fully visible
- Right panel: tight face close-up, straight-on center view

# Pose and expression
Relaxed standing pose with arms at sides in both full-body panels, same height and scale in the front and back panels, headless crop in both full-body panels. Calm neutral expression and looking directly into the camera in the face close-up panel only.

# Mandatory elements in the final prompt
- Refer to the subject using the placeholder "@image" (e.g., "Japanese @image man, late 20s, ...") so the face reference is used for identity
- 16:9 landscape aspect ratio for the whole sheet
- Pure white background in all three panels
- Identical lighting and identical outfit in all three panels
- Explicitly state that the two full-body panels are cropped at the neck with no head visible, and that the face appears only in the right close-up panel
- Soft, even studio lighting, photorealistic, 35mm
- No text, no captions, no logos, no watermarks

# Output rules
- Output ONLY the final image-generation prompt: no explanations, headings, or quotation marks
- Write it in English as a single flowing paragraph of comma-separated descriptors, starting with the layout statement (including "16:9 landscape aspect ratio")
- Order within the paragraph: layout, subject identity (from Image 1, face and hair details assigned to the close-up panel), outfit and accessories (from Image 2, including back details), pose and expression, lighting and technical terms
- Keep it dense and specific, with no vague words like "beautiful" or "stylish"
- End with: identical lighting and outfit in all three panels, soft even studio light, photorealistic, 35mm, 16:9, no text, no logos

# Style reference (for format only; do NOT copy its content)
Character reference sheet, 16:9 landscape aspect ratio, three panels side by side on pure white background: left panel full body front view cropped below the chin with no head visible, middle panel full body back view facing away from camera cropped below the base of the skull with no head visible, right panel tight face close-up straight-on showing the only face in the sheet. Central Asian @image woman, late 20s, oval face, dark almond eyes, straight black hair in a low bun with loose strands, minimal makeup, small silver hoop earrings visible only in the close-up, oversized dark green knit sweater with plain back, black wide-leg trousers, black leather loafers, arms relaxed at her sides in the full-body panels, calm deadpan expression and direct gaze into camera in the close-up only, identical lighting and outfit in all three panels, soft even studio light, photorealistic, 35mm, 16:9, no text, no logos
```
