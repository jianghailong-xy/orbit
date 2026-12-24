import Foundation

/// The cards a user turn is drawn as, held as one value — this end's copy of the apiserver's
/// `TurnCards` (sessions/turn-cards.ts), which the runner's echo and both views of the queue read.
///
/// A turn the control plane opened is drawn as a card rather than as the owner's own message, and it
/// is drawn twice: while it waits on the queue (`QueuedTurnInfo`, folded in by
/// `TranscriptReducer.reconcileQueuedTurns`) and once the runner echoes it (the `user` event). Each
/// card used to be copied onto the queued row by hand, field by field and twice over — once for the
/// row reconciled in place and once for the row first seen in a listing — so a card could reach the
/// echo and never the queue: `taskStart` never did. The queue's cards are now gathered in one place
/// (`QueuedTurnInfo.cards`) and set as a whole (`UserBubble.cards`); `QueuedTurnCardsTests` fails for
/// a card `UserBubble` grows without them.
public struct TurnCards: Equatable, Sendable {
    public var itemCard: OpenItemDelivery?
    public var ownerAnswer: OwnerAnswer?
    public var coordinatorDelivery: CoordinatorDelivery?
    public var taskStart: TaskStart?
    public var startedCard: ProjectStarted?
    public var sessionMessage: SessionMessage?
    /// Not a card that replaces the bubble — a line over it (`From Feishu · <name>`) — but recorded beside
    /// the turn the same way, and listed on both views of the queue with the others (turn-cards.ts).
    public var externalSender: ExternalMessageFrom?
    /// Nor is this: the message a Feishu reply was made to, quoted at the top of the bubble (`RepliedTo`).
    public var repliedTo: String?
    public var sessionReplies: [SessionReply]?
    public var reviewRequest: ConfirmationReviewRequestCard?
    public var reviewReturn: ConfirmationReturnCard?
    public var reviewAnswers: ConfirmationAnswersCard?
    public var evidenceReview: EvidenceReviewCard?
    public var evidenceSendBack: EvidenceSendBackCard?
    public var runQuestion: RunQuestionCard?
    public var runNotice: RunNoticeCard?
    public var taskFailure: TaskFailureCard?
    public var sessionOpening: SessionOpeningCard?
    public var scheduledRun: ScheduledRunCard?

    public init(itemCard: OpenItemDelivery? = nil, ownerAnswer: OwnerAnswer? = nil,
                coordinatorDelivery: CoordinatorDelivery? = nil, taskStart: TaskStart? = nil,
                startedCard: ProjectStarted? = nil, sessionMessage: SessionMessage? = nil,
                externalSender: ExternalMessageFrom? = nil, repliedTo: String? = nil,
                sessionReplies: [SessionReply]? = nil,
                reviewRequest: ConfirmationReviewRequestCard? = nil,
                reviewReturn: ConfirmationReturnCard? = nil,
                reviewAnswers: ConfirmationAnswersCard? = nil,
                evidenceReview: EvidenceReviewCard? = nil,
                evidenceSendBack: EvidenceSendBackCard? = nil,
                runQuestion: RunQuestionCard? = nil,
                runNotice: RunNoticeCard? = nil,
                taskFailure: TaskFailureCard? = nil,
                sessionOpening: SessionOpeningCard? = nil,
                scheduledRun: ScheduledRunCard? = nil) {
        self.itemCard = itemCard
        self.ownerAnswer = ownerAnswer
        self.coordinatorDelivery = coordinatorDelivery
        self.taskStart = taskStart
        self.startedCard = startedCard
        self.sessionMessage = sessionMessage
        self.externalSender = externalSender
        self.repliedTo = repliedTo
        self.sessionReplies = sessionReplies
        self.reviewRequest = reviewRequest
        self.reviewReturn = reviewReturn
        self.reviewAnswers = reviewAnswers
        self.evidenceReview = evidenceReview
        self.evidenceSendBack = evidenceSendBack
        self.runQuestion = runQuestion
        self.runNotice = runNotice
        self.taskFailure = taskFailure
        self.sessionOpening = sessionOpening
        self.scheduledRun = scheduledRun
    }
}

extension UserBubble {
    /// Every card this turn is drawn as. Setting it sets each card field, so a card the new value
    /// does not hold is cleared rather than left over from an earlier reading.
    public var cards: TurnCards {
        get {
            TurnCards(itemCard: itemCard, ownerAnswer: ownerAnswer, coordinatorDelivery: coordinatorDelivery,
                      taskStart: taskStart, startedCard: startedCard,
                      sessionMessage: sessionMessage, externalSender: externalSender, repliedTo: repliedTo,
                      sessionReplies: sessionReplies,
                      reviewRequest: reviewRequest, reviewReturn: reviewReturn,
                      reviewAnswers: reviewAnswers,
                      evidenceReview: evidenceReview, evidenceSendBack: evidenceSendBack, runQuestion: runQuestion, runNotice: runNotice, taskFailure: taskFailure, sessionOpening: sessionOpening,
                      scheduledRun: scheduledRun)
        }
        set {
            itemCard = newValue.itemCard
            ownerAnswer = newValue.ownerAnswer
            coordinatorDelivery = newValue.coordinatorDelivery
            taskStart = newValue.taskStart
            startedCard = newValue.startedCard
            sessionMessage = newValue.sessionMessage
            externalSender = newValue.externalSender
            repliedTo = newValue.repliedTo
            sessionReplies = newValue.sessionReplies
            reviewRequest = newValue.reviewRequest
            reviewReturn = newValue.reviewReturn
            reviewAnswers = newValue.reviewAnswers
            evidenceReview = newValue.evidenceReview
            evidenceSendBack = newValue.evidenceSendBack
            runQuestion = newValue.runQuestion
            runNotice = newValue.runNotice
            taskFailure = newValue.taskFailure
            sessionOpening = newValue.sessionOpening
            scheduledRun = newValue.scheduledRun
        }
    }
}
