CREATE INDEX playback_events_performance_occurred ON playback_events(occurred_at)
  WHERE performance IS NOT NULL AND event_type IN ('first_frame', 'error', 'buffer');
