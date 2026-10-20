# Product Requirements Document: AI Ad Video Creation Platform

**Status:** Draft  
**Product:** AdSurf Business (working name)  
**Initial audience:** Japanese small and medium-sized businesses, local shops, and product sellers  
**Category references:** Creatify.ai and Arcads  
**Last updated:** 2026-10-19

## 1. Summary

Build a SaaS product that helps a business owner turn basic information about a shop or product into a detailed, production-ready plan for short-form advertising videos. The owner can provide information in natural language, URLs, Google Maps URLs, and images; choose a creative style, video format, duration, and additional notes; then review and refine an AI-generated creative plan.

The AI uses a coordinated set of creative roles to plan the ad and produce a complete production brief. The brief is then compiled into multiple generation prompts, one per independently generated shot or clip. A change of scene, shot, or camera angle creates a separate generation unit and prompt. Each prompt contains the same full project context and complete shot plan, with only the shot-selection instruction varying. This gives each generation shared knowledge of the full video and supports consistent clips that can be stitched together in sequence.

The product's core output is a finished short-form video assembled from AI-generated shots/clips, plus the production brief and prompts used to create them. Users can also export the brief and prompts for an external creator or production agency.

## 2. Problem

Small business owners often have useful information about their business but lack the time or expertise to turn it into a coherent short-form ad. Existing creation tools can generate content, but users still need to decide the audience, message, format, script, shots, visual direction, and editing requirements. When a video is split into multiple generated clips, missing context or inconsistent prompts can make the clips difficult to assemble.

Users need a guided process that preserves their business details and creative decisions, surfaces important unknowns, and produces consistent, scene-by-scene instructions.

## 3. Goals

- Let a business owner provide shop or product context through text, URLs, Google Maps URLs, and images.
- Guide users through creative choices without requiring advertising or production expertise.
- Produce a coherent ad concept, script, scene plan, and production brief.
- Preserve user-provided information and decisions throughout AI collaboration.
- Generate one video prompt per independently generated shot or clip, including when the scene or camera angle changes, with common project context repeated in every prompt.
- Generate all planned clips and stitch them together in the intended order as a finished video.
- Support Japanese-language content and Japan-relevant business and social video use cases.

## 4. Non-goals for the initial release

- Building or training a foundational video generation model.
- Fully automated publishing to social platforms.
- Replacing a professional production agency for every production need.
- Guaranteeing performance, reach, or sales outcomes for generated ads.

## 5. Target users and primary use case

### Primary user

A Japanese business owner or marketer at a small business who wants to create a short social video ad but does not know how to write a production brief or detailed video prompts.

### Primary use case

1. The user shares details about their shop or product.
2. The user selects a video style, format, length, and any extra notes.
3. AI collaborators develop a concept and resolve material gaps.
4. The user reviews and edits the plan.
5. The product creates a complete production brief and a set of shot prompts.
6. The product generates each shot/clip from its prompt, then stitches the completed shots together in the specified order. The user can review the result or hand off the brief and prompts to a production team.

## 6. Product principles

- **Keep the user's facts intact:** Preserve source details and do not silently invent business facts, product claims, prices, or availability.
- **Make unknowns visible:** Distinguish confirmed information, user preferences, AI recommendations, assumptions, and unresolved questions.
- **Keep creative decisions coherent:** Every collaborator and every shot prompt uses the same current project context.
- **Make the output executable:** Include concrete scripts, shots, timing, audio, continuity, and editing directions.
- **Keep the user in control:** Let users review and edit extracted information, creative decisions, scripts, and prompts.
- **Design for Japanese users:** Support Japanese input and output, Japanese examples and formats, and natural Japanese dialogue and on-screen text.

## 7. User workflow and requirements

### 7.1 Business and product intake

The user can provide one or more of:

- Free-form description of a business, shop, service, or product
- Website or product URL
- Google Maps URL for a physical location
- Uploaded images, such as product, food, shop interior, staff, or reference images
- Optional supporting details such as price, location, hours, offers, differentiators, and restrictions

The system organizes provided and extracted information into a reviewable business context. Users can correct or remove extracted details. Information that cannot be verified should be labeled as unknown or unconfirmed rather than stated as fact. After business/product intake, the creative-selection flow follows the user's proposed order: style, format, video length, then additional notes. All inputs must be collected before the creative plan is finalized.

**Acceptance criteria**

- Users can enter a description and add relevant URLs and images to the same project.
- Extracted information is shown to the user for review before it is treated as confirmed project context.
- The system identifies missing or ambiguous information that could materially affect the ad.
- The project context retains the source of important facts where available (for example, user text, website, map listing, or image).

### 7.2 Creative choices

The user can choose or request recommendations for:

- **Style** (visual expression), for example UGC-style, crayart, 2D animation, or 3D animation
- **Format** (content structure), for example:
  - UGC・体験レビュー
  - 訪問レポ・店内ツアー
  - 食レポ・リアクション
  - 開封・購入品紹介
  - 使い方・ミニチュートリアル
  - ビフォーアフター
  - 比較・ランキング
  - 裏側・制作風景
  - 店員・店主の紹介
  - ASMR・質感動画
  - トレンド音源・ネタ
  - お客さん参加型
- Video length
- Intended platform or placement, if known
- Optional notes and preferences

Style and format are separate choices. The system may recommend a combination based on the business context, but the user can change it.

**Acceptance criteria**

- Style and format are represented as distinct project fields.
- Users can provide additional notes without being forced to fill every optional field.
- The selected length is reflected in the scene timings and total planned runtime.
- If a requested combination appears unsuitable, the AI explains the concern and offers alternatives without silently changing the selection.

### 7.3 AI creative collaboration

The system coordinates the following ten distinct agent roles to produce a single coherent plan. Each role participates as a separate identity in the discussion and contributes its own perspective. Roles may use the same underlying model, but they must not be collapsed into one undifferentiated response:

- **Meeting coordinator:** Maintains the complete conversation and project context, tracks decisions and open questions, resolves conflicting suggestions, and writes the final production notes.
- **Marketer / planner:** Defines the intended audience, message, value proposition, and desired response.
- **Creative director:** Defines the concept, hook, tone, format execution, visual direction, scene flow, and CTA.
- **Copywriter / scriptwriter:** Writes the hook, script, avatar dialogue, narration, and on-screen text with timing.
- **Director:** Turns the creative direction into clear performance and production instructions, coordinates how each scene should be executed, and checks that the scenes serve the concept.
- **Performer / creator:** Plans the on-camera performance, including actions, expressions, delivery, and interaction with the product or location. For AI-generated talent, defines the avatar performance requirements.
- **Camera operator / cinematographer:** Defines framing, camera position and movement, shot size, focus, and capture requirements for each scene, including smartphone or camera guidance where relevant.
- **Stylist / food stylist:** Specifies product, food, wardrobe, props, and set presentation so they look appropriate and consistent.
- **Video editor:** Defines pacing, clip order, cuts, transitions, subtitles, music, sound effects, and continuity across generated clips.
- **Motion graphics specialist:** Specifies animated text, callouts, diagrams, graphic overlays, and their timing and visual treatment.

Every collaborator must receive the same current project context, including all user-provided information and assets in usable form, selected style and format, length, notes, the complete conversation record, decisions, assumptions, and unresolved questions. Image assets must be available for inspection or represented through faithful visual descriptions and asset references. Agents must not be given only a partial intake or a lossy summary that omits relevant prior details.

All agent-to-agent discussion must be conducted in Japanese. When source material or user input is in another language, agents may retain exact original-language quotes where useful, but their analysis, questions, replies, and decisions are in Japanese. The coordinator maintains a canonical project notebook containing the complete Japanese-language discussion record, a concise summary, sourced facts, user decisions, AI recommendations, assumptions, open questions, agent replies, and final decisions. This record must be retained in a user-readable form and the product must support showing the discussion and coordinator's summary to the user. The coordinator shares that notebook and the complete current project context with every agent on every turn. Agents discuss, ask and answer questions, and respond to one another's contributions until every role reports no remaining question or follow-up and no reply is pending. If a material unknown requires user input, the coordinator asks the user and resumes the discussion with the answer included. There is no normal product-imposed round limit: discussion ends on convergence, not because a fixed number of turns has elapsed. An extremely high technical ceiling may be used only as a safeguard against a malfunctioning loop; if it is reached, the system must surface unresolved items and must not represent the discussion as fully resolved. The coordinator uses the complete notebook as the source for the final brief and prompts.

**Acceptance criteria**

- Every agent turn has access to the complete current context packet.
- Every agent can access the complete conversation, all relevant user-provided knowledge and assets, and prior agent contributions.
- All agent-to-agent analysis and discussion is in Japanese, with source-language quotations retained where needed.
- The complete discussion record and coordinator summary are retained and can be displayed to the user.
- Agents can ask follow-up questions and respond to other agents; the coordinator tracks pending replies and each role's unresolved questions.
- The coordinator records decisions and preserves relevant details from the conversation.
- No unsupported business facts or product claims are introduced as confirmed facts.
- The system surfaces material unresolved questions for user review.
- The user can review and edit the proposed plan before prompt generation.

### 7.4 Production brief

The approved production brief must contain enough information for an external agency or creator to produce the video without needing to reconstruct the planning discussion. It must reflect the decisions and instructions from all ten agents: coordinator, marketer/planner, creative director, copywriter/scriptwriter, director, performer/creator, camera operator, stylist/food stylist, video editor, and motion graphics specialist.

The brief includes:

- Business/product facts, source notes, and relevant assets
- Objective, target audience, key message, and intended viewer response
- Platform, aspect ratio or placement needs when specified, and total duration
- Style, format, tone, and creative concept
- Opening hook for the first one to two seconds
- Complete scene order and timing
- For each scene: A-roll/B-roll designation, visual action, location/background, framing/camera movement, avatar or performer direction, dialogue or voiceover, on-screen text, and audio direction
- For each generated shot: stable shot ID and order, parent scene, shot type, camera angle, duration, visual action, dialogue/audio, and transition/continuity notes
- Camera and lighting details such as shot size, camera position/movement, brightness, color palette, and visual treatment
- Subtitle wording, placement, and visual treatment
- Visual and audio continuity requirements across scenes
- CTA and its intended action (for example, save, comment, visit profile, visit shop, or purchase)
- Required assets, production/editing notes, fixed rules, and unresolved items

**Acceptance criteria**

- The brief specifies both the overall video and each scene in actionable terms.
- Dialogue and on-screen text are tied to specific scenes and timings.
- A-roll, B-roll, and any voiceover use are clearly identified.
- Unconfirmed details and assumptions are visibly labeled.
- The brief can be exported or copied in a readable format.

### 7.5 Shot prompt generation

The system generates a separate prompt for every independently generated shot or clip. Split prompts whenever the scene, shot, or camera angle changes, including changes within A-roll, within B-roll, between A-roll and B-roll, or between other shot types. Each independently generated shot is its own generation unit, even when several shots belong to one narrative scene. Each prompt must contain:

1. **Shot instruction:** A clear instruction at the beginning identifying the requested output, such as “Generate Shot 1 (Scene 1 A-roll, front camera angle) only.”
2. **Set the scene:** The location, environment, background, time, lighting/brightness, color palette, framing, camera movement, visual action, and relevant props or assets.
3. **Avatar / performer direction:** Appearance, role, wardrobe, expression, movement, delivery, and language, when applicable.
4. **Avatar dialogue or voiceover:** Exact words, language, delivery, and timing for the requested scene. If there is no spoken line, explicitly say so and specify whether ambient audio or music is needed.
5. **Shared project context:** All material business/product information and source notes, user-provided notes and assets, audience, message, concept, style, tone, platform/format, coordinator decisions from the agent discussion, complete scene and shot breakdown, and surrounding-scene context.
6. **Fixed rules:** Requirements that remain consistent across all scenes, including avatar identity, product appearance, location, wardrobe, visual style, language, factual/claim constraints, and other continuity rules.
7. **Scene-specific output limits:** Make clear that the generation must produce only the requested scene and must not include dialogue or actions belonging to other scenes.

All shot prompts must be compiled from the coordinator's complete notebook and the same canonical project brief, preserving every material user-provided fact, note, asset reference, agent decision, production requirement, and fixed rule. Each prompt starts with a shot-selection instruction such as “Generate Shot 1 (Scene 1, A-roll, front camera angle) only.” The remaining prompt body—including the complete dialogue/script, every scene and shot's plan, shared project context, and all fixed rules—is repeated consistently across prompts. The selected shot is identified by the opening instruction; the prompt tells the video model to use that shot's specific dialogue and visual direction and not to generate the other shots. Shared prompt content must not be rephrased or omitted between prompts, so the only planned difference between prompt bodies is the opening shot-selection instruction. Other shots remain available as context for continuity, not as instructions to generate them in the current clip.

Each prompt must state how the clip fits into the full video and preserve continuity with adjacent scenes. For B-roll, specify whether the clip is silent, includes natural/ambient sound, or leaves room for voiceover. State the intended duration and any transition or edit handles where useful.

**Acceptance criteria**

- There is one prompt per independently generated shot/clip in approved sequence; any change of scene, shot, or camera angle creates a separate prompt, regardless of whether it is A-roll, B-roll, or another shot type.
- Every prompt includes shot setup, applicable avatar direction and dialogue, shared context, full scene/shot context, and fixed rules.
- Every prompt clearly requests only its designated clip.
- The complete shared prompt body is identical across the prompt set; only the opening clip-selection instruction changes.
- Full script and other scenes are available as context, but the model is told not to perform them in the current clip.
- The output includes assembly order and editing/continuity notes for stitching the clips together.
- Users can inspect and edit individual prompts and regenerate the prompt set from the canonical brief.

### 7.6 Clip generation and assembly

After the user approves the brief and prompt set, the product generates every shot/clip through a supported video-generation provider. It tracks generation status and associates each result with its prompt and shot/scene ID. Once all required shots are ready, the product stitches them into one video in the approved order. The assembled video follows the planned timing and edit notes, including cuts/transitions, audio continuity, subtitle continuity, and any suggested overlap or trim handles. The user can review the assembled result and regenerate an individual shot or the full set when needed. Provider selection and implementation details remain open product decisions.

**Acceptance criteria**

- Each approved shot prompt can be submitted for video generation, and the resulting clip is associated with the correct shot/scene ID.
- The system shows which shots are pending, generating, complete, or failed.
- The final assembly does not start until all required shots have completed or the user explicitly chooses to proceed with a documented missing shot.
- Completed shots are stitched in approved sequence and the final output is reviewable.
- Regenerating a shot updates the correct position in the assembly without changing other shots unless the user requests it.

## 8. Core data model

Each project should retain the following logical records:

- **Business context:** Facts, descriptions, sources, assets, and confirmation status
- **Creative settings:** Objective, audience, style, format, length, platform, and user notes
- **Collaboration notebook:** Conversation/history reference, summary, agent contributions, decisions, assumptions, and open questions
- **Production brief:** Approved concept, script, scene plan, production requirements, and fixed rules
- **Scene and shot:** Stable scene and shot IDs/order, shot type (including A-roll/B-roll), camera angle, timing, visual direction, dialogue/audio, text, continuity notes, and asset references
- **Shot prompt:** Generated prompt content and the canonical brief/version from which it was compiled

Edits to shared project facts or fixed rules should make affected prompts stale and allow the user to regenerate them consistently.

## 9. Non-functional requirements

- Japanese is supported throughout intake, collaboration, briefs, and prompts; user-provided language preferences are respected.
- Agent-to-agent discussion uses Japanese, and the user can inspect the Japanese discussion record and coordinator summary.
- The interface makes long briefs and prompt sets easy to review, edit, copy, and export.
- Project and asset data are kept associated with the correct user and project.
- URL and image interpretation failures are reported clearly, with a manual-entry fallback.
- The system should preserve revisions so users can recover an earlier approved brief or prompt set.
- Prompt generation should use a canonical source of truth to avoid accidental differences between shot prompts.

## 10. Success measures

Initial product success should be measured by:

- Intake completion rate
- Percentage of users who reach and approve a production brief
- Percentage of approved briefs that produce a complete shot prompt set
- Percentage of prompt sets that successfully generate all required clips and assemble into a reviewable video
- User edits required to make the brief usable
- Prompt consistency across scenes, assessed through shared-field comparison and user feedback
- User rating of whether the brief could be handed to a creator or agency
- Repeat project creation and export/copy usage

Specific targets should be set after baseline usage data is available.

## 11. Risks and mitigations

- **Context gets lost in agent collaboration:** Use a canonical context packet and coordinator notebook; pass the full current context to every agent.
- **Prompts drift between scenes:** Compile all prompts from the same approved brief and shared fixed-rules section; validate shared fields before presenting the set.
- **Prompt size becomes excessive:** Keep a structured canonical brief, include the full scene plan and shared context in every prompt as requested, and monitor provider limits. Never silently compress or omit context; if a provider cannot accept the complete prompt, disclose the limitation and offer an explicit provider-compatible option for the user to choose.
- **AI invents business facts or claims:** Track sources and confirmation status, and label unknowns and assumptions.
- **The collaboration takes too long or loops:** End normally only when all roles have no pending questions or follow-ups and no replies are outstanding. Do not stop productive discussion at an ordinary round limit. An extremely high technical safeguard may detect malfunctioning loops and must surface unresolved work rather than mark it complete.
- **Selected format is a poor fit for the product or platform:** Explain the tradeoff and suggest options while preserving the user's choice unless they approve a change.
- **Generation clips do not match perfectly:** Include repeated identity, style, set, product, and audio continuity rules in every prompt, then provide explicit assembly guidance.

## 12. Open product decisions

- Which video generation providers should be supported first, and how should provider-specific prompt differences be handled while preserving shared prompt consistency?
- Which platforms and aspect ratios are in the first release?
- Should the user always choose style and format, or can the system recommend and preselect them?
- What user-question policy should be used when agents identify missing information that is not a material blocker?
- How should uploaded images and extracted web/map data be represented in prompts for each target generation provider?
- Which content review, advertising, and platform-specific restrictions should be checked before exporting a brief?
- Which export formats are needed first (copyable prompt set, PDF, or editable document)?

## 13. MVP scope recommendation

The first release should support project intake; reviewable business-context extraction; separate style and format selection; duration and notes; AI collaboration with a visible decision notebook and all ten specified role responsibilities; editable production brief; shot-by-shot prompt generation from one canonical context; video generation for each planned shot; and ordered stitching into a reviewable final video. Automated publishing and a large library of provider-specific prompt adapters can follow after validating that users value and can use the generated video and production package.
