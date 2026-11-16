-- VED owned declared-font storage (HIS arch B, schema-correction split) - additive only.
-- Author: VED task agent (detached packet). HIS reviews/applies; renumber to
-- the next free migration id at apply time. Matches host/db/node-studio-schema.ts
-- (studioVedFontContents / studioVedFontRefs).
--
-- Auth FK: references the quoted "user" table (same contract as migration 0001).
--
-- Design contract (HIS checkpoint5 resolution): immutable owned CONTENT is
-- separated from FACE/DECLARATION refs. Content never cascades on one
-- workflow's deletion; deleting a workflow removes only its refs; content is
-- reclaimed by guarded GC after an atomic no-ref/no-lease check under the
-- same per-user advisory lock. Dedup within ONE owner only - a known digest
-- never grants another user content.

BEGIN;

CREATE TABLE IF NOT EXISTS studio_ved_font_contents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  sha256 text NOT NULL,
  size_bytes integer NOT NULL,
  expanded_bytes integer,
  container text NOT NULL,
  object_key text NOT NULL UNIQUE,
  source_url text NOT NULL,
  license text,
  state text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS studio_ved_font_contents_user_sha
  ON studio_ved_font_contents (user_id, sha256);
CREATE INDEX IF NOT EXISTS studio_ved_font_contents_user
  ON studio_ved_font_contents (user_id);

ALTER TABLE studio_ved_font_contents
  ADD CONSTRAINT studio_ved_font_contents_container_chk CHECK (container = 'woff2');
ALTER TABLE studio_ved_font_contents
  ADD CONSTRAINT studio_ved_font_contents_size_chk CHECK (size_bytes > 0);
ALTER TABLE studio_ved_font_contents
  ADD CONSTRAINT studio_ved_font_contents_sha_chk CHECK (sha256 ~ '^[0-9a-f]{64}$');
ALTER TABLE studio_ved_font_contents
  ADD CONSTRAINT studio_ved_font_contents_state_chk CHECK (state IN ('active', 'tombstoned'));

CREATE TABLE IF NOT EXISTS studio_ved_font_refs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  content_id uuid NOT NULL REFERENCES studio_ved_font_contents(id) ON DELETE RESTRICT,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  workflow_id uuid NOT NULL REFERENCES studio_workflows(id) ON DELETE CASCADE,
  node_id text NOT NULL,
  family text NOT NULL,
  weight integer NOT NULL,
  style text NOT NULL,
  subset text NOT NULL,
  unicode_range text,
  snapshot_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS studio_ved_font_refs_decl
  ON studio_ved_font_refs (content_id, workflow_id, node_id, family, weight, style, subset);
CREATE INDEX IF NOT EXISTS studio_ved_font_refs_entity
  ON studio_ved_font_refs (workflow_id, node_id);
CREATE INDEX IF NOT EXISTS studio_ved_font_refs_content
  ON studio_ved_font_refs (content_id);
CREATE INDEX IF NOT EXISTS studio_ved_font_refs_user
  ON studio_ved_font_refs (user_id);

ALTER TABLE studio_ved_font_refs
  ADD CONSTRAINT studio_ved_font_refs_style_chk CHECK (style IN ('normal', 'italic'));
ALTER TABLE studio_ved_font_refs
  ADD CONSTRAINT studio_ved_font_refs_weight_chk CHECK (weight BETWEEN 1 AND 1000);

-- Job pins: inserted in the render enqueue transaction; cascade only with
-- the job row's own retention purge, so retained replay history keeps its
-- font bytes. Content GC requires zero pins AND zero refs.
CREATE TABLE IF NOT EXISTS studio_ved_font_job_pins (
  job_id uuid NOT NULL REFERENCES studio_ved_render_jobs(id) ON DELETE CASCADE,
  content_id uuid NOT NULL REFERENCES studio_ved_font_contents(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, content_id)
);
CREATE INDEX IF NOT EXISTS studio_ved_font_job_pins_content
  ON studio_ved_font_job_pins (content_id);

-- Publication pins: authoritative immutable refs written by publish and
-- cascaded by unpublish; GC requires zero publication pins too.
CREATE TABLE IF NOT EXISTS studio_ved_font_publication_pins (
  publication_id uuid NOT NULL REFERENCES studio_marketplace_publications(id) ON DELETE CASCADE,
  content_id uuid NOT NULL REFERENCES studio_ved_font_contents(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (publication_id, content_id)
);
CREATE INDEX IF NOT EXISTS studio_ved_font_pub_pins_content
  ON studio_ved_font_publication_pins (content_id);

COMMIT;
