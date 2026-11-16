---
name: location-reference
description: 動画全体で一貫させる場所・背景の16:9参照画像を作る。既存画像のアップロードや空間・照明の詳細確認から進める。
---

# Location reference
This is an app workflow guide, not an exact ComfyUI location template. No location-specific template was identified in the named workflow inventory.

## Shared execution rules
- Start from the user's agreed asset needs. Ask whether they already have references and invite uploads. If references are missing, gather concrete descriptions. Do not invent that an image was attached.
- Use list_project_images and view_images to identify and inspect project images. Never infer image contents from filenames.
- Before generating, use list_image_models to check reference support, landscape 16:9 support, and configuration. The user must have asked to generate; loading a skill is not generation approval.
- Keep the ordered original reference image IDs for both delegate.referenceImageIds and generate_image.referenceFileIds. Pass reference texts in delegate.task, clearly labeled by role. Images reach the subagent in the specified order, with no parent history or child tools.
- Use the subagent's returned result as the generation prompt, not a parent-authored substitute. Send the same original references to generate_image. Preserve the requested landscape 16:9 layout.
- If delegation or reference reading fails, report that failure and do not generate with missing references. After generation is requested, say it is pending, not completed, until completion is confirmed.

## Location details
Ask for the place type, indoor/outdoor, architectural style, spatial layout, important permanent objects, materials/colors, time of day, weather and lighting, and intended visual style. Ask for existing location images first. Distinguish fixed continuity details from camera choices that can change per shot. Gather missing important details before generation; do not invent a whole location when the user has supplied only a vague label.

## Delegation
Send a self-contained task to delegate with the agreed location details and ordered original project reference image IDs. Ask for ONE English landscape 16:9 image-generation prompt for a reusable location reference, preserving the supplied geometry, materials, colors and lighting. If supplied references are text only, say so. Avoid added people, text or logos unless requested. Return only the image-generation prompt. Use that returned prompt with the same original image references for generate_image, subject to the shared generation-intent and model checks above.
