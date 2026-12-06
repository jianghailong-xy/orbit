import { ConflictException } from '@nestjs/common';
import { PROJECT_ALWAYS_AUTOMATIC } from '@orbit/shared';

/**
 * Every project is Automatic (docs/all-projects-automatic-design.md §3.4): what the doors do with a
 * sender that still has the switch.
 *
 * ONE RULE FOR EVERY DOOR
 * =======================
 * `true` or absent is accepted and writes nothing; `false` is refused and writes nothing. Refused
 * rather than ignored, because a silently dropped field reads as a write that happened, and a start
 * that went ahead as Automatic after its owner switched that off would begin merging into main
 * against what the card said.
 *
 * The doors: `PATCH /projects/:id` and `POST /projects` (`ProjectsService.update`, `.create`),
 * `POST /projects/:id/start` (`ProjectAcceptanceService.startProject`) and `project_request_start`
 * (`ProjectOpenItemService.requestStart`). The runner's `project_create` and `project_update` never
 * get this far with either name: `RunnerProjectsController.refuseGovernance` refuses both, whatever
 * the value, and so does the user door for a personal access token.
 *
 * WHAT THE SERVER KEEPS SENDING
 * =============================
 * Constants, for the installed clients that read them, until the minimum supported versions are
 * past this change:
 * - `coordinatorEnabled: true` on every project read (`ALWAYS_AUTOMATIC_READ`). An installed Apple or
 *   Android build draws its switch from it.
 * - `automatic: true` in every start settings the server builds (`ALWAYS_AUTOMATIC_SETTING`).
 *   Installed Apple and Android builds drop the whole start request without it.
 * A start record or a start request stored before this is served as stored, `false` included.
 */

/** The two names a client could write Automatic with. No door writes either any more. */
export const RETIRED_AUTOMATIC_FIELDS = ['coordinatorEnabled', 'automatic'] as const;

/** What every project read says about the retired switch. */
export const ALWAYS_AUTOMATIC_READ = { coordinatorEnabled: true } as const;

/** What every start settings the server builds says about it. */
export const ALWAYS_AUTOMATIC_SETTING = { automatic: true } as const;

const EVERY_PROJECT_IS_AUTOMATIC =
  'Every project is Automatic now: its coordinator decides when tasks are done, handles failed '
  + 'checks and merges a project branch into main.';

/** What an owner's client is told. */
export const PROJECT_ALWAYS_AUTOMATIC_MESSAGE =
  `${EVERY_PROJECT_IS_AUTOMATIC} To stop a project, pause it. Update the app if it still shows an `
  + 'Automatic switch.';

/** What a coordinator's `project_request_start` is told. */
export const PROJECT_ALWAYS_AUTOMATIC_REQUEST_MESSAGE =
  `${EVERY_PROJECT_IS_AUTOMATIC} Leave \`automatic\` out and send the request again: nothing was filed.`;

/**
 * Refuse a request that names Automatic off, under either name: 409 `PROJECT_ALWAYS_AUTOMATIC`.
 * Called before a door reads or writes anything the request is about, so a refusal wrote nothing.
 */
export function refuseAutomaticOff(
  sent: { automatic?: unknown; coordinatorEnabled?: unknown },
  message: string = PROJECT_ALWAYS_AUTOMATIC_MESSAGE,
): void {
  if (sent.automatic !== false && sent.coordinatorEnabled !== false) return;
  throw new ConflictException({ code: PROJECT_ALWAYS_AUTOMATIC, message });
}
