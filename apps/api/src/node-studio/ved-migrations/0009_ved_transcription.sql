BEGIN;
CREATE TABLE studio_ved_transcription_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
 workflow_id uuid NOT NULL REFERENCES studio_workflows(id) ON DELETE CASCADE,
 node_id text NOT NULL,
 project_id uuid NOT NULL REFERENCES studio_video_edit_projects(id) ON DELETE CASCADE,
 request_id uuid NOT NULL,
 input_version integer NOT NULL CHECK(input_version>=0),
 input_edit_revision text NOT NULL,
 scene_id text NOT NULL,
 language text NOT NULL CHECK(length(language) BETWEEN 2 AND 16),
 runtime_qualification_id text NOT NULL,
 input_snapshot jsonb NOT NULL,
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','cancel_requested','succeeded','failed','canceled')),
 result jsonb,
 result_disposition text NOT NULL DEFAULT 'pending' CHECK(result_disposition IN ('pending','applied','discarded')),
 claim_token uuid,
 lease_expires_at timestamptz,
 error_code text,
 error_message text,
 created_at timestamptz NOT NULL DEFAULT now(),
 started_at timestamptz,
 finished_at timestamptz,
 CHECK((status IN ('running','cancel_requested')) = (claim_token IS NOT NULL AND lease_expires_at IS NOT NULL)),
 CHECK((claim_token IS NULL) = (lease_expires_at IS NULL)),
 CHECK(status<>'succeeded' OR result IS NOT NULL),
 CHECK(result_disposition<>'applied' OR status='succeeded')
);
CREATE UNIQUE INDEX studio_ved_transcription_one_active ON studio_ved_transcription_jobs(workflow_id,node_id) WHERE status IN ('queued','running','cancel_requested');
CREATE UNIQUE INDEX studio_ved_transcription_request ON studio_ved_transcription_jobs(user_id,request_id);
CREATE INDEX studio_ved_transcription_owner ON studio_ved_transcription_jobs(user_id,created_at);
CREATE TABLE studio_ved_transcription_pins (
 job_id uuid NOT NULL REFERENCES studio_ved_transcription_jobs(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN ('asset','font')),
 ref_id uuid NOT NULL,
 PRIMARY KEY(job_id,kind,ref_id)
);
CREATE INDEX studio_ved_transcription_pins_ref ON studio_ved_transcription_pins(kind,ref_id);
COMMIT;
