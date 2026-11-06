> HISTORICAL (2026-11-06): this PRD captures the ORIGINAL ad-focused product
> intent (AI ad video creation for Japanese shops). The current product
> direction is a general-purpose, node-based AI video generation platform
> (Node Studio - see docs/node-studio/). Sections below are kept as product
> history and source requirements where still relevant; they are not the
> current product scope. Do not cite ad-specific requirements here as current
> goals without checking against the Node Studio docs.

# Product Requirements Document: AI Ad Video Creation Platform

**Status:** Draft  
**Product:** AdSurf Business (working name)  
**Initial audience:** Japanese small and medium-sized businesses, local shops, and product sellers  
**Category references:** Creatify.ai and Arcads  
**Last updated:** 2026-10-20

## 1. Summary

Build a SaaS product that helps a business owner turn basic information about a shop or product into a detailed, production-ready plan for short-form advertising videos. The owner provides information and images through a Japanese chat, selects or describes creative preferences, and refines the plan conversationally until it is ready for production. The assistant can inspect and update all project material, research the user's website and relevant images, and manage the complete scene-reference and video-generation workflow through tools.

The AI uses a coordinated set of creative roles to plan the ad and produce a complete production brief. The brief is then compiled into multiple generation prompts, one per independently generated shot or clip. A change of scene, shot, or camera angle creates a separate generation unit and prompt. Each prompt contains the same full project context and complete shot plan, with only the shot-selection instruction varying. This gives each generation shared knowledge of the full video and supports consistent clips that can be stitched together in sequence.

The product's core output is a set of AI-generated shots/clips and, when the user explicitly requests 「最終動画をダウンロード」, a finished short-form video assembled from the currently selected shot versions. The product also retains the production brief and prompts used to create them. Users can export the brief and prompts for an external creator or production agency.

## 2. Problem

Small business owners often have useful information about their business but lack the time or expertise to turn it into a coherent short-form ad. Existing creation tools can generate content, but users still need to decide the audience, message, format, script, shots, visual direction, and editing requirements. When a video is split into multiple generated clips, missing context or inconsistent prompts can make the clips difficult to assemble.

Users need a guided process that preserves their business details and creative decisions, surfaces important unknowns, and produces consistent, scene-by-scene instructions.

## 3. Goals

- Let a business owner provide shop or product context through chat, website URLs, and images. Google Maps is out of scope for the initial release.
- Guide users through creative choices without requiring advertising or production expertise.
- Produce a coherent ad concept, script, scene plan, and production brief.
- Preserve user-provided information and decisions throughout AI collaboration.
- Generate one video prompt per independently generated shot or clip, including when the scene or camera angle changes, with common project context repeated in every prompt.
- Generate all planned clips and let users review/edit them individually; stitch them into a finished video only after the user explicitly requests final download.
- Let users revise a generated video by selecting an individual shot/chunk, entering prompt notes, and regenerating that shot while preserving the rest of the video.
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
6. The product generates each shot/clip from its prompt and shows each completed shot for review. It does not assemble a final video automatically.
7. The user can select a shot, enter prompt notes, regenerate it, and continue editing individual shots. When ready, the user explicitly requests 「最終動画をダウンロード」; the product then assembles the currently selected shot versions. The user can also hand off the brief and prompts to a production team.

## 6. Product principles

- **Keep the user's facts intact:** Preserve source details and do not silently invent business facts, product claims, prices, or availability.
- **Make unknowns visible:** Distinguish confirmed information, user preferences, AI recommendations, assumptions, and unresolved questions.
- **Keep creative decisions coherent:** Every collaborator and every shot prompt uses the same current project context.
- **Make the output executable:** Include concrete scripts, shots, timing, audio, continuity, and editing directions.
- **Keep the user in control:** Let users review and edit extracted information, creative decisions, scripts, and prompts.
- **Make the product feel clear and polished:** Use a cohesive Japanese-first visual system and make the next action easy to understand at every step.
- **Japanese throughout:** All system-authored text sent to any AI model and all text the product displays to a user must be Japanese. Translate or summarize non-Japanese source text into Japanese before passing it to a model or showing extracted content. Original user-provided files and URLs may be retained as source assets, but any text extracted from them for agent context or product UI must be Japanese.

## 7. User workflow and requirements

### 7.0 Chat-led production journey

The primary creation experience is one persistent Japanese-language conversation with an AI video-production coworker. Replace the multi-step project-creation modal and disconnected AI-meeting screen with a chat-first journey. The assistant's goal is to guide the user to a production-ready video plan without getting sidetracked.

The assistant maintains a live, editable checklist of product/shop information, useful website content and images, style, format, duration, output aspect ratio, narration speed, audience, message, CTA, and additional requirements. The checklist is shared context for the conversation and agent team, not a closed form or a gate that prevents users from adding or changing information later. Offer quick-select options for common choices such as style, format, duration, aspect ratio, and narration pace while always allowing natural-language input. The initial Gemini Omni Video integration supports 9:16 portrait and 16:9 landscape output; if the user has a different placement in mind, explain the provider limit and preserve any cropping or placement note for production. The assistant should infer known details from user messages, uploaded images, website content, and earlier decisions; ask only the most useful next question; and accept later corrections at any time.

The assistant acts through an extensible, server-side, project-scoped tool set. It can inspect the entire conversation, checklist, current project, website extraction, uploaded and generated images, scene plan, prompts, generations, and job status. It can search the web and images, extract public website text and relevant image candidates, update project facts and creative choices, create or revise the scene plan, generate or replace scene reference images, and generate or regenerate video scenes. All tool actions use validated application APIs and preserve a canonical Japanese project context. Expensive actions use the existing credit estimate, balance, and top-up flow. The model must not receive raw database, payment-provider, or Kie credentials.

If the user goes off topic, answer briefly when useful and naturally return to the next production-relevant question. Do not force redundant checklist questions when the information is already present. Preserve every user decision, correction, image, and creative detail through subsequent planning and generation.

When the available information supports a coherent plan, the AI team develops it using the ten distinct production roles. Present the user with a concise, readable scene-by-scene summary containing the complete script and the images assigned as references to each scene. Keep the detailed production notes available, but do not overwhelm the user with raw agent deliberation by default. The user gives feedback in the same chat; the assistant updates the shared context and plan, then presents the revised concise summary. Provide a clear 「動画を生成」 action beside the chat composer when the plan is ready. A user can also request supported edits directly in chat, such as changing a scene's reference image, script, or visual treatment; the assistant interprets the target and carries out the change without a separate specialized editor UI.

Reference-image planning is sequential and continuity-aware. For each scene, the assistant chooses only the relevant user-provided, website-discovered, public-search, and previously generated references. Generate an additional still only when needed. Later scene planning can reuse canonical product, talent, location, or style references and earlier scene outputs when continuity calls for them. Display the assigned references within the corresponding concise scene summary. The same image-generation model supports both prompt-only and image-conditioned reference generation; model IDs are configurable.

**Acceptance criteria**

- New project intake and later revisions use one persistent Japanese chat experience rather than a multi-step creation modal followed by a separate meeting screen.
- The live checklist is visible as helpful progress, remains editable through chat, and does not close intake when first complete.
- Common creative choices can be selected with quick replies or entered naturally in chat.
- The assistant uses project-scoped tools to look up and update project material, research websites and images, revise plans and references, and initiate generation.
- The assistant remains focused on reaching a production-ready plan and returns to the next useful production question after brief off-topic replies.
- All material decisions, extracted information, user uploads, styles, scene references, and revisions carry forward into later agent work and prompts.
- The scene summary shows complete dialogue/script and assigned reference images for every scene.
- User feedback and image/scene changes are handled in the same chat; no special-purpose image-selection or image-editing panel is required.
- The user can start video generation from the chat composer after reviewing the plan; paid actions use the credit estimate and existing insufficient-credit flow.

### 7.1 Business and product intake

The user can provide one or more of:

- Free-form description of a business, shop, service, or product
- Website or product URL
- Uploaded images, such as product, food, shop interior, staff, or reference images
- Optional supporting details such as price, location, hours, offers, differentiators, and restrictions

The system organizes provided and extracted information into a reviewable Japanese-language business context. The user can correct or remove extracted details in chat. Non-Japanese text from descriptions, websites, or text visible in images is translated or summarized into Japanese before it is used by agents or displayed as extracted content. The original source remains available as a source asset. Information that cannot be verified should be labeled as unknown or unconfirmed rather than stated as fact. Style, format, video length, aspect ratio, narration speed, and additional notes are gathered naturally through the open chat; the assistant can return to any of them after planning begins. The assistant offers 9:16 for vertical social placements and 16:9 for landscape video, and records the chosen ratio in the shared production context. Website extraction covers public page text and relevant image candidates. Google Maps ingestion is not supported in the initial release.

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
- Output aspect ratio (9:16 portrait or 16:9 landscape for the initial video provider)
- Intended platform or placement, if known
- Optional notes and preferences

Style and format are separate choices. The system may recommend a combination based on the business context, but the user can change it.

**Acceptance criteria**

- Style and format are represented as distinct project fields.
- Users can provide additional notes without being forced to fill every optional field.
- The selected length is reflected in the scene timings and total planned runtime.
- The selected aspect ratio is included in every shot prompt, passed to video generation, and used for final assembly.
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

All text sent to AI models, including agent instructions, context packets, user notes, extracted source content, and discussion messages, must be Japanese. Translate or summarize non-Japanese user/source text into Japanese before model use; original-language text must not be passed through as quotations. Visual assets may be provided as images, but any text extracted from an image for agent context must be translated into Japanese. All agent-to-agent discussion must be conducted in Japanese. Model responses must be checked and normalized to Japanese before they are recorded as discussion, shown to the user, or passed to another agent. The coordinator maintains a canonical project notebook containing the complete Japanese-language discussion record, a concise summary, sourced facts, user decisions, AI recommendations, assumptions, open questions, agent replies, and final decisions. This record must be retained in a user-readable form and the product must support showing the discussion and coordinator's summary to the user. All text shown to the user, including briefs, prompts, status, validation messages, and errors, must be Japanese. The coordinator shares that notebook and the complete Japanese-language project context with every agent on every turn. Agents discuss, ask and answer questions, and respond to one another's contributions until every role reports no remaining question or follow-up and no reply is pending. If a material unknown requires user input, the coordinator asks the user in Japanese and resumes the discussion with the answer included in Japanese. There is no normal product-imposed round limit: discussion ends on convergence, not because a fixed number of turns has elapsed. An extremely high technical ceiling may be used only as a safeguard against a malfunctioning loop; if it is reached, the system must surface unresolved items and must not represent the discussion as fully resolved. The coordinator uses the complete notebook as the source for the final brief and prompts.

**Acceptance criteria**

- Every agent turn has access to the complete current context packet.
- Every agent can access the complete conversation, all relevant user-provided knowledge and assets, and prior agent contributions.
- All text sent to any AI model is Japanese, including source-derived context and edit notes.
- All product-authored text displayed to the user is Japanese, including the complete discussion record, coordinator summary, briefs, prompts, and errors.
- Model responses are checked and normalized into Japanese before being persisted as discussion, forwarded to another agent, or displayed.
- The complete discussion record and coordinator summary are retained in Japanese and can be displayed to the user.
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

The system generates a separate Japanese-language prompt for every independently generated shot or clip. Split prompts whenever the scene, shot, or camera angle changes, including changes within A-roll, within B-roll, between A-roll and B-roll, or between other shot types. Each independently generated shot is its own generation unit, even when several shots belong to one narrative scene. Dialogue, voiceover, subtitles, on-screen text, and other generated language in the video must be Japanese. Each prompt must contain:

1. **Shot instruction:** A clear instruction in Japanese at the beginning identifying the requested output, such as 「ショット1（シーン1、Aロール、正面カメラアングル）のみを生成してください。」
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
- Dialogue, voiceover, subtitles, and on-screen text specified for generation are Japanese; generated shots with non-Japanese text or speech are flagged for correction before final assembly.
- The output includes assembly order and editing/continuity notes for stitching the clips together.
- Users can inspect and edit individual prompts and regenerate the prompt set from the canonical brief.

### 7.6 Clip generation and assembly

After the user approves the brief and prompt set, the product generates every shot/clip through the configured provider adapter. Kie.ai Gemini Omni Video is the initial provider/model. The product tracks generation status and associates each result with its prompt and shot/scene ID. Completed shots are individually reviewable and remain unassembled while the user considers edits or regenerations. The product must not start final stitching automatically when generation finishes or when a shot is accepted. Only an explicit user action to download the final video (「最終動画をダウンロード」) creates an assembly job using the currently selected version of each shot. The assembled video follows the planned timing and edit notes, including cuts/transitions, audio continuity, subtitle continuity, and any suggested overlap or trim handles. If the user later accepts a shot revision, keep the prior assembly immutable and mark it as an earlier version; create a new assembly only when the user requests another final download. Reuse an existing assembly if its exact selected shot-version set and assembly settings already match. The adapter must allow a provider/model change without redesigning the workflow.

**Acceptance criteria**

- Each approved shot prompt can be submitted for video generation, and the resulting clip is associated with the correct shot/scene ID.
- The system shows which shots are pending, generating, complete, or failed.
- Every completed shot can be reviewed individually without assembling the full video.
- No assembly job is created when generation completes or when an edited shot is accepted.
- Final assembly starts only after the user explicitly requests 「最終動画をダウンロード」 and all required shots have completed, or the user explicitly chooses to proceed with a documented missing shot.
- The requested assembly uses the currently selected version of each shot, in approved order, and the user can review/download the output.
- If the selected shot versions or assembly settings have changed since a prior export, the older assembly remains unchanged and is identified as an earlier version.
- A regenerated shot is tracked as a new version for the same timeline position and does not change other shots.

### 7.7 Prompt-based video editing

After a shot has been generated, the user can select it from the shot list and enter natural-language notes describing the desired change. If the notes are not Japanese, translate them into Japanese before passing them to a model and show the Japanese version to the user. The product regenerates only the selected shot. Accepting a revision changes the active version for that timeline position; other shots remain untouched. It does not trigger assembly. The user can keep reviewing and revising shots, and request final download whenever ready.

The edit prompt is a versioned, shot-scoped revision of the original generation prompt. It retains the complete canonical project context, full shot plan, dialogue/script, selected shot details, and fixed continuity rules, then includes the user's requested changes as a clearly identified edit instruction. When supported by the configured provider, the previous clip should also be supplied as a visual reference for the revision. The edit instruction may change the selected shot's direction; it must not silently change the project's other fixed rules or any other shot. If the requested change conflicts with a fixed rule or another scene, the system surfaces the conflict for resolution before generation.

The original prompt set remains immutable. An edited shot gets a new prompt/generation version linked to the original shot, original prompt, user edit notes, and source clip. Users can review the edit prompt and generated revision before choosing it as the active shot version. Accepting the revision does not assemble the video. Prior clip and assembly versions remain available for recovery; a new assembly is created only after the user requests final download.

**Acceptance criteria**

- Users can select a specific shot/chunk from the generated video and submit edit notes for that shot.
- The regenerated prompt preserves the shared project context and fixed rules, and clearly identifies the user notes as instructions for the selected shot only.
- Only the selected shot is regenerated; other shot generation records and active clips remain unchanged.
- The user can review the revised clip and accept or reject it before replacing the active clip.
- Accepting a revised clip updates the active version for its timeline position without starting assembly.
- The user can continue editing after all shots are generated; only 「最終動画をダウンロード」 starts assembly.
- Requesting final download assembles the active shot-version set; a later shot revision does not overwrite the prior assembly.
- The user can recover a prior clip or video assembly version.

### 7.8 Interface and interaction design

The interface is for Japanese business owners who may not know advertising or video-production terminology. Use shadcn/ui as a customizable component foundation, not as the complete product design. Define a coherent visual system for typography, color, spacing, hierarchy, icons, motion, and component states. Build workflow-specific components for business intake, project progress, shot review, generation status, prompt-based edits, and final download. Keep product-authored text Japanese, use plain language, and explain production terms when they cannot be avoided.

The project flow should make progress, current step, saved state, and next action clear. Let users return to a draft without losing intake, discussion, brief, prompt, or shot-version work. During generation, show per-shot status and actionable recovery for failures. After generation, make individual clips easy to browse and preview, and make shot revision available from the selected clip. Keep 「最終動画をダウンロード」 as an explicit export action; generation completion and shot acceptance must never start assembly.

Design layouts responsively for desktop and mobile, with desktop optimized for reviewing many shots and mobile remaining practical for intake and clip review. Provide visible focus states, keyboard operation for core flows, readable Japanese text, sufficient contrast, and clear loading, empty, success, and error states. Use motion sparingly and never make it the only way to understand status or state changes.

**Acceptance criteria**

- Each workflow step has a clear title, progress indication, and primary next action in Japanese.
- Intake, agent progress, brief review, per-shot generation, shot editing, and final download use a consistent visual system.
- Users can distinguish pending, generating, ready, failed, selected, and stale states without relying on color alone.
- Users can preview and revise individual clips from the shot workflow and can tell that final assembly has not started until they request the download.
- The final-download action is distinct from shot generation and shot acceptance.
- Core flows work at mobile and desktop sizes and are operable by keyboard with visible focus.
- Loading, empty, success, and error states explain what happened and what the user can do next.
- The UI uses customized shadcn/ui components and project-specific layouts, rather than relying on unmodified component defaults as the full design.

## 8. Core data model

Each project should retain the following logical records:

- **Business context:** Facts, descriptions, sources, assets, and confirmation status
- **Creative settings:** Objective, audience, style, format, length, platform, and user notes
- **Collaboration notebook:** Conversation/history reference, summary, agent contributions, decisions, assumptions, and open questions
- **Production brief:** Approved concept, script, scene plan, production requirements, and fixed rules
- **Scene and shot:** Stable scene and shot IDs/order, shot type (including A-roll/B-roll), camera angle, timing, visual direction, dialogue/audio, text, continuity notes, and asset references
- **Shot prompt:** Generated prompt content and the canonical brief/version from which it was compiled
- **Shot generation/version:** Provider task, source clip, generation status, rendered prompt version, user edit notes, and accepted/rejected state
- **Video assembly/version:** Ordered active shot versions, assembly settings, the explicit user download request, and each assembled output. Shot revisions do not automatically create assembly versions.

Edits to shared project facts or fixed rules should make affected prompts stale and allow the user to regenerate them consistently.

## 9. Non-functional requirements

- All model-bound text and all product-authored user-facing text must be Japanese. Non-Japanese input text is translated or summarized into Japanese before agent/model use or display; original source files remain available as source assets.
- Agent-to-agent discussion uses Japanese, and the user can inspect the Japanese discussion record and coordinator summary.
- The interface makes long briefs and prompt sets easy to review, edit, copy, and export.
- The interface uses a cohesive Japanese-first design system, responsive layouts, accessible interaction states, and clear recovery/status feedback throughout the project flow.
- Project and asset data are kept associated with the correct user and project.
- URL and image interpretation failures are reported clearly, with a manual-entry fallback.
- The system should preserve revisions so users can recover an earlier approved brief or prompt set.
- Prompt generation should use a canonical source of truth to avoid accidental differences between shot prompts.

## 10. Success measures

Initial product success should be measured by:

- Intake completion rate
- Percentage of users who reach and approve a production brief
- Percentage of approved briefs that produce a complete shot prompt set
- Percentage of explicit final-video download requests that successfully assemble and deliver a reviewable video
- User edits required to make the brief usable
- Prompt consistency across scenes, assessed through shared-field comparison and user feedback
- User rating of whether the brief could be handed to a creator or agency
- Repeat project creation and export/copy usage
- Percentage of generated videos with a successful prompt-based shot revision

Specific targets should be set after baseline usage data is available.

## 11. Risks and mitigations

- **Context gets lost in agent collaboration:** Use a canonical context packet and coordinator notebook; pass the full current context to every agent.
- **Prompts drift between scenes:** Compile all prompts from the same approved brief and shared fixed-rules section; validate shared fields before presenting the set.
- **Prompt size becomes excessive:** Keep a structured canonical brief, include the full scene plan and shared context in every prompt as requested, and monitor provider limits. Never silently compress or omit context; if a provider cannot accept the complete prompt, disclose the limitation and offer an explicit provider-compatible option for the user to choose.
- **AI invents business facts or claims:** Track sources and confirmation status, and label unknowns and assumptions.
- **The collaboration takes too long or loops:** End normally only when all roles have no pending questions or follow-ups and no replies are outstanding. Do not stop productive discussion at an ordinary round limit. An extremely high technical safeguard may detect malfunctioning loops and must surface unresolved work rather than mark it complete.
- **Selected format is a poor fit for the product or platform:** Explain the tradeoff and suggest options while preserving the user's choice unless they approve a change.
- **Generation clips do not match perfectly:** Include repeated identity, style, set, product, and audio continuity rules in every prompt, then provide explicit assembly guidance.
- **A local edit breaks continuity:** Reuse the canonical project context and fixed rules in every revision prompt, check the requested change against adjacent shots, and do not assemble automatically after acceptance; assemble only on a later explicit final-download request.

## 12. Open product decisions

- Which alternate video providers should be supported after the initial Kie.ai integration, and how should provider-specific prompt differences be handled while preserving shared prompt consistency?
- Which platforms and aspect ratios are in the first release?
- Should the user always choose style and format, or can the system recommend and preselect them?
- What user-question policy should be used when agents identify missing information that is not a material blocker?
- How should uploaded images and extracted web/map data be represented in prompts for each target generation provider?
- Which content review, advertising, and platform-specific restrictions should be checked before exporting a brief?
- Which export formats are needed first (copyable prompt set, PDF, or editable document)?

## 13. MVP scope recommendation

The first release should support project intake; reviewable business-context extraction; separate style and format selection; duration and notes; AI collaboration with a visible decision notebook and all ten specified role responsibilities; editable production brief; shot-by-shot prompt generation from one canonical context; video generation and individual review for each planned shot; prompt-based regeneration of a selected shot with preserved project context; and on-demand ordered stitching only after the user requests final-video download. Automated publishing and a large library of provider-specific prompt adapters can follow after validating that users value and can use the generated video and production package.

## 14. Technical requirements and provider decisions

### Authentication

- Support Google sign-in and email/password authentication.
- Associate projects, assets, usage, and billing records with the authenticated account.
- Keep authentication implementation replaceable behind the application's account/session boundary.
- Email verification, password recovery, and linking a Google identity to an existing email/password account must be defined in the authentication implementation.

### Payments

- Use Stripe for customer billing and payment processing.
- Use a recurring monthly subscription as the primary monetization model, with prices displayed and charged in Japanese yen. Consider annual billing after the monthly offer has been validated.
- Use a subscription plus credit balance model. Each active subscription grants a monthly credit allowance that refreshes at each subscription billing renewal; customers can also buy additional credit packs. Credits are the common billing unit for AI work, including agent discussion and video generation. Price the credit conversion from actual Kie task costs (or the versioned rate card when task-level cost is unavailable) with a margin that also accounts for payment processing, Stripe Billing, currency movement, and expected provider-failure costs.
- Use a customer-facing credit scale of 1,000 credits per ¥500 of credit-pack value (2 credits per ¥1). Keep the internal provider-cost ledger in currency and convert charges into this credit scale using the versioned cost-plus-margin rate card; change both consumption rates and credit grants together if the denomination changes.
- Current test catalog: ライト at ¥3,980/month with 8,000 monthly credits; スタンダード at ¥9,980/month with 22,000 monthly credits; プロ at ¥24,800/month with 56,000 monthly credits. One-time credit packs: 2,000 credits for ¥1,300; 6,500 credits for ¥4,200; 24,000 credits for ¥14,800. Monthly subscription credits refresh at billing renewal. Do not advertise fixed finished-ad counts because actual credit use depends on agent turns, shot count, generation settings, and retries.
- When the user selects a target video duration, show an upfront estimated credit allowance based on that duration and the current video-generation rate. Clearly label it as an estimate: actual credit use can be higher because of coordinator/agent model calls, the number and duration of independently generated shots, model/resolution settings, and user-requested regenerations. Do not imply that the duration estimate is a fixed all-in price or finished-ad guarantee.
- Meter agent model usage and each successful generated shot against the credit balance. Count every successful clip, including clips later rejected or replaced, because each generation is a separate provider call; the final assembled runtime does not determine usage. For example, a 30-second final ad assembled from six 8-second clips incurs generation usage for 48 seconds plus the agent discussion and any retries.
- Before starting a billable AI step, compare the available balance with its estimated credit cost. If the balance will not cover the next step, pause the workflow and show a Japanese dialog with the current balance, the estimated shortfall or top-up amount, and a way to buy credits and continue. Offer optional auto-recharge for future shortfalls, with the recharge pack/amount and any monthly limit clearly disclosed; enable it only after the customer opts in. If the user does not top up or has reached their configured limit, pause paid AI work without losing the project or its discussion state.
- For Stripe auto-recharge, obtain explicit consent to save a card for future off-session charges. When the user's opted-in recharge rule triggers, create a one-time Stripe off-session payment for the disclosed credit pack; grant credits only after a verified, idempotently processed success event. If Stripe reports a declined payment or requires customer authentication, pause paid AI work and ask the user to resolve the payment in-session. Let the user disable auto-recharge and change its pack and monthly limit in Japanese.
- Charge credit use based on the actual provider-reported cost when available, otherwise the applicable stored rate-card version, with the configured margin. Show estimated credit use before work and itemized actual credit use afterward in Japanese. Keep failed-generation refunds/reversals idempotent and distinguish provider failures from successful outputs the user chooses not to keep.
- Keep the MVP to a small number of subscription tiers, differentiated mainly by monthly included credits; add collaboration features such as additional brands, projects, or seats later. Do not advertise a guaranteed number of finished ads unless the offer states assumptions for shot count, duration, model/resolution, agent usage, and revisions.
- Include agent planning and brief creation in the credit model, while metering model usage for unit economics and runaway-loop detection. Preserve the product requirement that agent discussion ends by convergence rather than an ordinary round limit; retain the previously specified malfunction safeguard.
- Keep Stripe customer/subscription/payment identifiers associated with the application account; do not use Stripe as the source of truth for project access or generation task state.
- Apply payment state changes from verified Stripe webhooks and make webhook processing idempotent.
- Finalize unused monthly-credit rollover/expiry, purchased-credit expiry, trial size, auto-recharge pack and monthly limit, refunds, and failed-generation treatment before launch.

Kie agent and video-generation prices vary by model and settings. Maintain a versioned server-side price card that maps every billable AI operation (agent call or video shot) to its provider cost and customer credit deduction. Prefer task-level provider-reported charges when available; otherwise use the applicable stored rate-card version. Set the credit conversion and included monthly credit allowance to maintain the target margin after payment processing, Stripe Billing, currency movement, and provider-failure costs; update the rate schedule when Kie changes prices and communicate credit-price changes before they take effect. Record the price-card version and provider-reported or calculated cost for every operation. Display all user-facing pricing and usage explanations in Japanese. Stripe Japan currently lists 3.6% per successful card transaction and a separate 0.7% Stripe Billing fee on Billing transaction volume; include both in unit economics and verify current terms before launch. ([Kie pricing](https://kie.ai/pricing.html), [Stripe Japan pricing](https://stripe.com/jp/pricing), [Stripe Billing pricing](https://stripe.com/jp/billing/pricing))

### AI provider and model routing

- Use Kie.ai as the initial provider for language and video-generation models.
- Use Kie's `gemini-3-8-flash` route for the ten creative-agent roles, subject to a capability spike before production use.
- Use Kie's Gemini Omni Video model (`gemini-omni-video`) for generated shot clips.
- Keep model/provider choices in server-side configuration or a model registry, not scattered through agent or product logic. A model can be changed per capability (agent discussion, prompt review, video generation) without redesigning project data or workflow logic.
- Define a provider adapter boundary that normalizes request creation, asynchronous task IDs, status, results, usage/cost metadata, and errors. Provider-specific request/response payloads stay inside the adapter.
- Store the provider, model ID, adapter version, and prompt-template version with each AI run or generated shot so prior results remain attributable and reproducible.
- Keep Kie API credentials server-side and out of browser code and user-visible prompts.

Kie's current Gemini 3.8 Flash documentation labels the route as chat-only and says it is not yet adapted for agent use. The application must therefore implement multi-agent roles, turn-taking, context delivery, and convergence in its own orchestrator rather than assuming Kie supplies a native multi-agent runtime. Validate the exact chat, media-input, structured-output, context-size, and rate-limit behavior in a capability spike before relying on this route. The Kie documentation describes Gemini Omni Video as an asynchronous task API and recommends callbacks for production completion handling; implement durable task records and verified callback handling, with status queries for recovery. Prompts and all other natural-language text sent to Kie must be Japanese. ([Gemini 3.8 Flash API](https://docs.kie.ai/market/gemini/gemini-3-8-flash), [Gemini Omni Video API](https://docs.kie.ai/market/gemini-omni-video))

### Prompt template system

- Generate video prompts from a versioned, deterministic template rather than free-form concatenation by agents.
- Maintain a canonical shared prompt body containing the complete project context, sourced business facts, user notes and assets, objective, audience, concept, style, format, full scene/shot breakdown, complete script, fixed rules, and continuity/editing guidance.
- Render one prompt for each independently generated shot. The prompt begins with a shot-selection instruction identifying the shot ID, scene, shot type, and camera angle. All remaining shared prompt text is byte-for-byte identical across prompts in the same prompt-set version.
- Keep the complete script and all other shots in every Japanese-language prompt as continuity context, while explicitly instructing the video model to generate only the selected shot and use only that shot's assigned Japanese dialogue/action and on-screen text.
- Store template name/version, rendered prompt text, prompt-set version, project/brief version, and shot ID for each generation. Editing the brief or template creates a new prompt-set version; it must not silently overwrite the record used for an existing generation.
- For post-generation edits, create a new shot-scoped prompt version containing the unchanged canonical shared prompt body plus the user's explicit edit instruction. Keep the original prompt set immutable, and do not propagate a shot edit to other prompts or shots.
- Validate required template fields before dispatch. If required source material is unavailable or a provider's prompt limit is exceeded, show the issue and require an explicit user-approved alternative; never silently omit shared context.

### Asynchronous generation and assembly

- Submit approved shot prompts to the video-generation adapter and persist the task before returning control to the user.
- Use provider callbacks/webhooks where available, verify callback authenticity, and make callback processing idempotent. Retain a reconciliation path that queries task status if a callback is delayed or lost.
- Track queued, submitted, generating, succeeded, failed, and canceled states for each shot, plus assembly states such as not requested, queued, assembling, succeeded, failed, and canceled.
- Treat each regenerated shot as a new generation/version linked to its source clip; update the active shot version only after user acceptance. Do not assemble on generation completion or acceptance.
- Retry transient failures safely without creating duplicate billable generations where the provider supports idempotency; otherwise require an explicit retry action and record the new task.
- Create an assembly job only after an explicit final-download request, and only when required shots have succeeded or the user explicitly accepts an incomplete assembly.

### Recommended MVP application stack

The founder already has a Hetzner VPS with 2 vCPU, 4 GB RAM, 40 GB local disk, and a stated monthly cost of about $8. Use it for a low-cost MVP: application, authentication, Postgres, background jobs, and sequential video assembly can all run there. Keep replaceable provider adapters and avoid coupling product data to this hosting choice. Kie.ai, Google OAuth, Stripe, and transactional email delivery remain external services. A single VPS is a single failure domain; configure off-site backups before storing real customer data.

- **Frontend:** React + TypeScript + Vite. Build a static single-page app and serve it through Caddy on the VPS. Use Tailwind CSS and shadcn/ui as customizable, accessible component foundations; customize component tokens and compose workflow-specific layouts within a product-specific design system. Build all product-authored interface text in Japanese. Add a pre-rendered public landing page if organic search becomes an acquisition priority.
- **Application API/server:** Node.js + TypeScript + Fastify, behind Caddy for HTTPS and reverse proxying. Use Docker Compose to isolate the web API, background worker, and reverse proxy. The API handles authenticated application requests, Stripe checkout and verified webhooks, Kie requests and callbacks, signed media URL issuance, and orchestration. Keep provider secrets in server-side environment variables/secrets.
- **Database and authentication:** Run PostgreSQL on the VPS and connect it only to application services and an authenticated administrative path; do not expose the database port publicly. Use Better Auth in the TypeScript application for Google OAuth and email/password, backed by PostgreSQL. Better Auth's current documentation lists built-in email/password and social sign-on support and a PostgreSQL adapter. Use Postgres as the durable source of truth for users, projects, notebook/conversation records, briefs, prompt versions, shot and generation state, assembly versions, usage, and Stripe references. Enforce account/project ownership in every server query and authorization check; never trust a browser-supplied user or project ID.
- **Object/media storage:** Use a private Cloudflare R2 bucket from the start for original uploads, reference images, Kie-generated source clips, thumbnails, and assembled videos. Keep media bytes off the VPS except for temporary FFmpeg working files, and keep them out of Postgres. The VPS API issues short-lived R2 presigned upload and download URLs after checking account/project ownership, file size/type, and quota. Configure bucket CORS for the application origin, keep the bucket private, and never expose credentials or permanent public object URLs. Store object keys, ownership, size, content type, checksum, retention/deletion state, and generation/version references in Postgres. Apply per-account quotas and lifecycle cleanup. R2 currently includes 10 GB-month of Standard storage, 1 million Class A operations, and 10 million Class B operations per month, with no egress fees; usage beyond the free allowance is billed. Recheck pricing before launch.
- **Background jobs:** Run a separate worker process on the VPS for Kie task reconciliation, assembly, and cleanup. Use a Postgres-backed job table with claim/lease, retry count, idempotency key, and recovery of expired leases; this avoids adding Redis or a queue service at MVP scale. Postgres remains the durable source of truth, and workers must be safe to retry.
- **Video assembly:** Run FFmpeg in the isolated background worker, never in the request path. The worker downloads approved ordered clips from R2 to temporary VPS disk, applies required trims/transitions/audio/subtitles when specified, uploads a versioned MP4 and thumbnail back to R2, and records completion in Postgres. Start with one assembly job at a time on this shared-resource 2-vCPU/4-GB VPS. Add per-account quotas, timeouts, cancellation, disk cleanup, and monitoring. Confirm runtime, memory, and throughput with representative videos before production; scale or move assembly to dedicated compute if it competes with API responsiveness.
- **External services:** Kie.ai through server-side adapters for agent text and video generation; Stripe for billing; Google OAuth for sign-in; Resend for transactional email. Standard Google OAuth sign-in does not require a separate authentication hosting subscription. Stripe Japan's standard plan has no setup or monthly fee but currently charges 3.6% per successful card payment. Resend's free plan currently includes 3,000 emails/month with a 100-email daily cap. Verify current terms and any identity-verification requirements before launch. Treat Kie, Stripe, and email callbacks as untrusted input until signature/authenticity checks pass.

#### Recommended media lifecycle

1. Browser asks the authenticated API for upload authorization. The API checks account, project, file size/type, and quota, then returns a short-lived R2 presigned URL. The browser uploads directly to R2; the API verifies completion and records the asset in Postgres.
2. The application submits each approved shot to Kie and persists the provider task ID. On verified completion callback, it promptly downloads the generated output and stores it in the project's private R2 namespace; do not depend on Kie's output URL remaining available.
3. When the user explicitly requests 「最終動画をダウンロード」, the application checks the active shot-version set and assembly settings, then creates a durable Postgres job if a matching assembly is not already available. The FFmpeg worker downloads clips from R2 to temporary VPS disk, assembles them, uploads the versioned output and thumbnail to R2, then removes temporary files.
4. The UI obtains short-lived R2 playback/download URLs through the authenticated API. Selecting or accepting a regenerated shot updates the active shot version but does not launch assembly. The user may continue editing; only a later final-download request assembles the then-current shot set. Earlier assemblies remain unchanged and recoverable until their retention period expires.
5. Scheduled cleanup removes expired assets according to the disclosed retention policy. Automated encrypted Postgres backups are copied off the VPS and restoration is periodically verified; R2 provides the media object store and version/retention controls defined by product policy.

Use opaque identifiers in object keys (for example `accounts/{accountId}/projects/{projectId}/shots/{shotId}/generations/{generationId}.mp4`), validate access in the application API, and avoid embedding business names or other personal information in paths. Define upload limits, retention periods, account deletion behavior, and backup/recovery expectations before public launch.

#### Low-cost deployment tiers and cost expectations

- **Prototype / private alpha:** Use the existing VPS for the full application, PostgreSQL, Better Auth, and one-at-a-time FFmpeg assembly; use Cloudflare R2 for media. The known hosting bill is about $8 USD/month, and R2 starts at $0 within its monthly free allowance. Standard Google OAuth sign-in has no separate hosting charge; Resend currently has a $0 tier with 3,000 emails/month and a 100-email daily cap. Stripe standard pricing has no setup/monthly fee but currently charges 3.6% per successful card payment in Japan. Kie generation is usage-priced. R2 currently includes 10 GB-month of Standard storage, 1 million Class A operations, and 10 million Class B operations, with no egress fees. Set budget alerts and quotas because excess usage is billed.
- **Production readiness:** Before public signup or storing valuable customer data, configure automated encrypted off-site Postgres backups, restore testing, monitoring/alerts, security updates, and disk thresholds. R2 stores media independently of the VPS, so a VPS failure does not remove video objects; define deletion, retention, and recovery behavior for both stores. Recheck current R2 prices and quotas before launch.
- **Scale path:** Re-evaluate VPS CPU/RAM and storage using measured generation volume, clip sizes, API load, and FFmpeg duration. Add a separate worker/server or managed object storage if video jobs compete with API responsiveness or local storage becomes constrained.

Implementation and pricing references (recheck before launch): [Better Auth installation and database support](https://better-auth.com/docs/installation), [Better Auth OAuth providers](https://better-auth.com/docs/concepts/oauth), [Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing/), [R2 presigned URLs](https://developers.cloudflare.com/r2/api/s3/presigned-urls/), [Stripe Japan pricing](https://stripe.com/jp/pricing), [Resend pricing](https://resend.com/pricing), and [Google Identity Services setup](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid). The shadcn/ui [introduction](https://ui.shadcn.com/docs) describes its editable component-source approach.

### Technical open decisions

- Validate the proposed Japanese-yen subscription tiers and 2-credits-per-yen denomination against Kie costs and typical agent usage and shots/revisions per finished ad; set agent/video model rate factors, auto-recharge defaults and monthly limits, free-trial scope, and credit rollover/expiry.
- Finalize credit reservation, settlement, and refunds for failed, regenerated, or prompt-edited work.
- Verify Kie model support and limits for image references, prompt length, generation durations, concurrency, callbacks, output retention, and costs.
- Finalize media size limits, retention periods, deletion behavior, and backup/recovery expectations.
- Verify Cloudflare Container compatibility and performance for the chosen FFmpeg workflow, output formats, and maximum video duration.
- Verify Better Auth account linking, transactional email delivery configuration, and Google OAuth callback setup for production.


## Product decision update (2026-10-21)

The initial multi-shot generation workflow is superseded. Generate one complete ad as a single video request; do not create a separate generated clip for each scene or camera change. The planning assistant may describe a beginning, middle, and end inside one full-video prompt, but the stored production plan creates exactly one video-generation unit.

Use Kie.ai Wan 3.0 (`wan/3-0-video`) for video generation. Supported ad duration is an integer from 2 to 30 seconds. The prompt sends that exact duration and the project aspect ratio in one request. Generation output is previewed directly in the in-app player. Prompt edits regenerate the full ad. No FFmpeg assembly is needed for this workflow.

At 720P, estimate provider usage at 16 Kie credits per second, reserve corresponding customer credits before the request, and settle using the provider-reported actual usage. Pricing must remain configurable if the provider changes rates. Preserve prior multi-shot projects and their generated media; this update applies to new and revised plans going forward.
