import postgres from 'postgres';
const sql=postgres(process.env.DATABASE_URL,{max:1});
try{await sql.unsafe(`
CREATE TABLE IF NOT EXISTS studio_projects (project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,revision integer NOT NULL DEFAULT 0,document jsonb NOT NULL,updated_at timestamp NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS studio_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,request_id uuid NOT NULL,revision integer NOT NULL,action text NOT NULL,created_at timestamp NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS studio_event_request_idx ON studio_events(project_id,request_id);
CREATE TABLE IF NOT EXISTS studio_tasks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,request_id uuid NOT NULL,base_revision integer NOT NULL,kind text NOT NULL,state text NOT NULL DEFAULT 'queued',input jsonb NOT NULL,output jsonb,error text,provider_credits text,created_at timestamp NOT NULL DEFAULT now(),updated_at timestamp NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS studio_task_request_idx ON studio_tasks(project_id,request_id);
`);console.log('Studio additive schema ready')}finally{await sql.end()}
