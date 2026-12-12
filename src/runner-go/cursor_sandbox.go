package main

import "context"

type cursorSandbox = autoSandbox

func detectCursorSandbox(ctx context.Context, job *ClaimedSession, workspace string) (*cursorSandbox, string) {
	return detectAutoSandbox(ctx, job, workspace)
}
