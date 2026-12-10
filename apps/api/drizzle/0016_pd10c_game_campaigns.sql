CREATE TABLE "game_campaigns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"level_id" text NOT NULL,
	"topic_id" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"day" jsonb NOT NULL,
	"retries" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "game_runs" ADD COLUMN "campaign_id" uuid;--> statement-breakpoint
ALTER TABLE "game_runs" ADD COLUMN "night_index" integer;--> statement-breakpoint
ALTER TABLE "game_campaigns" ADD CONSTRAINT "game_campaigns_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "game_campaigns_user_created_idx" ON "game_campaigns" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "game_campaigns_one_active_idx" ON "game_campaigns" USING btree ("user_id","level_id") WHERE "game_campaigns"."status" = 'active';--> statement-breakpoint
ALTER TABLE "game_runs" ADD CONSTRAINT "game_runs_campaign_id_game_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."game_campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "game_runs_campaign_idx" ON "game_runs" USING btree ("campaign_id");