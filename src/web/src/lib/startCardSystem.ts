// The shared numbers of the start card (docs/design/start-card-system.md, section 7), in px. OrbitKit
// (`StartProject`, in pt) and Android (`StartProjectCopy`, in dp) name the same values, and
// startCardSystem.parity.test.ts pins these to the spec's table.

/** The review's layout is compact below this surface width, and regular from it. */
export const START_REVIEW_COMPACT_BELOW = 720;
/** The review's layout is wide from this surface width, and regular below it. */
export const START_REVIEW_WIDE_FROM = 1100;
/** The plan column in the wide layout. index.css writes the same number into the start dialog's grid. */
export const START_REVIEW_PLAN_COLUMN = 680;
/** The smallest scale at which a whole-graph fit of the plan is accepted. */
export const PLAN_GRAPH_MIN_FIT = 0.7;
/** The scale the pannable plan graph opens at. */
export const PLAN_GRAPH_READABLE_ZOOM = 0.75;
/** The fixed height of the one-column plan preview. */
export const PLAN_PREVIEW_HEIGHT = 260;
