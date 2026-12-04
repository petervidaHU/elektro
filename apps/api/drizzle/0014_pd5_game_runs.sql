CREATE TABLE "game_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"level_id" text NOT NULL,
	"topic_id" text NOT NULL,
	"design" jsonb NOT NULL,
	"result" jsonb NOT NULL,
	"practice_attempt_id" uuid,
	"seed" bigint,
	"nights_survived" integer,
	"penalties" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "game_runs" ADD CONSTRAINT "game_runs_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_runs" ADD CONSTRAINT "game_runs_practice_attempt_id_practice_attempts_id_fk" FOREIGN KEY ("practice_attempt_id") REFERENCES "public"."practice_attempts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "game_runs_user_created_idx" ON "game_runs" USING btree ("user_id","created_at");