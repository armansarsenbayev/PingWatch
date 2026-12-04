CREATE TABLE "check_stats_hourly" (
	"monitor_id" uuid NOT NULL,
	"hour" timestamp with time zone NOT NULL,
	"total" integer NOT NULL,
	"failures" integer NOT NULL,
	"p50_ms" integer,
	"p95_ms" integer,
	CONSTRAINT "check_stats_hourly_monitor_id_hour_pk" PRIMARY KEY("monitor_id","hour")
);
--> statement-breakpoint
ALTER TABLE "check_stats_hourly" ADD CONSTRAINT "check_stats_hourly_monitor_id_monitors_id_fk" FOREIGN KEY ("monitor_id") REFERENCES "public"."monitors"("id") ON DELETE cascade ON UPDATE no action;