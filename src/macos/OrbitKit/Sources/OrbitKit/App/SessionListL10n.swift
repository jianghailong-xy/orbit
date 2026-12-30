import Foundation

// The session list's words for values other files own, in one UI language. The values keep their
// English words (`word`, `tip`, `title`), which tests and identity read; a view draws these.

extension SessionDisplayState {
    public func localizedWord(_ l10n: OrbitL10n) -> String {
        switch self {
        case .queued:        return l10n.t(OrbitL10n.Sessions.displayQueued)
        case .running:       return l10n.t(OrbitL10n.Sessions.displayRunning)
        case .idle:          return l10n.t(OrbitL10n.Sessions.displayIdle)
        case .sandboxQueued: return l10n.t(OrbitL10n.Sessions.displaySandboxQueued)
        }
    }

    /// `glyph`, labelled in one UI language.
    public func localizedGlyph(_ l10n: OrbitL10n) -> SessionStatusGlyph {
        SessionStatusGlyph(shape: glyph.shape, tone: glyph.tone, label: localizedWord(l10n), pulse: glyph.pulse)
    }

    /// `SessionDisplay.spoken` in one UI language: the state, then its marks.
    public func localizedSpoken(_ marks: [SessionMark], _ l10n: OrbitL10n) -> String {
        ([localizedWord(l10n)] + marks.map { $0.localizedWord(l10n) }).joined(separator: ", ")
    }
}

extension SessionMark {
    public func localizedWord(_ l10n: OrbitL10n) -> String {
        switch self {
        case .needsYou:               return l10n.t(OrbitL10n.Common.needsYou)
        case .failed:                 return l10n.t(OrbitL10n.Sessions.displayFailed)
        case .orbitError:             return l10n.t(OrbitL10n.Sessions.failureMarkOrbitError)
        case .limitReached:           return l10n.t(OrbitL10n.Sessions.failureMarkLimitReached)
        case .providerUnavailable:    return l10n.t(OrbitL10n.Sessions.failureMarkProviderUnavailable)
        case .signInNeeded:           return l10n.t(OrbitL10n.Sessions.failureMarkSignInNeeded)
        case .accountNeedsAction:     return l10n.t(OrbitL10n.Sessions.failureMarkAccountNeedsAction)
        case .setupNeeded:            return l10n.t(OrbitL10n.Sessions.failureMarkSetupNeeded)
        case .messageRefused:         return l10n.t(OrbitL10n.Sessions.failureMarkMessageRefused)
        case .checkFailed:            return l10n.t(OrbitL10n.Sessions.failureMarkCheckFailed)
        case .waitingForPrerequisite: return l10n.t(OrbitL10n.Sessions.failureMarkWaitingForPrerequisite)
        case .retrying:               return l10n.t(OrbitL10n.Sessions.displayRetrying)
        case .onHold:                 return l10n.t(OrbitL10n.Sessions.displayOnHold)
        case .accountPaused:          return l10n.t(OrbitL10n.Sessions.displayAccountPaused)
        case .runnerUnreachable:      return l10n.t(OrbitL10n.Sessions.displayRunnerUnreachable)
        }
    }
}

extension SessionRowIcon {
    public func localizedTip(_ l10n: OrbitL10n) -> String {
        switch self {
        case .failed:     return SessionMark.failed.localizedWord(l10n)
        case .retrying:   return SessionMark.retrying.localizedWord(l10n)
        case .onHold:     return SessionMark.onHold.localizedWord(l10n)
        case .background: return l10n.t(OrbitL10n.Sessions.displayBackground)
        case .willResume: return l10n.t(OrbitL10n.Sessions.displayWillResume)
        }
    }
}

extension SessionView {
    public func localizedTitle(_ l10n: OrbitL10n) -> String {
        switch self {
        case .all:       return l10n.t(OrbitL10n.Sessions.listAll)
        case .open:      return l10n.t(OrbitL10n.Common.statusOpen)
        case .completed: return l10n.t(OrbitL10n.Common.statusCompleted)
        case .trash:     return l10n.t(OrbitL10n.Common.statusTrash)
        }
    }
}

extension ProjectStatus {
    public func localizedLabel(_ l10n: OrbitL10n) -> String {
        switch self {
        case .open:      return l10n.t(OrbitL10n.Sessions.projectStatusOpen)
        case .done:      return l10n.t(OrbitL10n.Sessions.projectStatusDone)
        case .cancelled: return l10n.t(OrbitL10n.Sessions.projectStatusCancelled)
        case .unknown:   return l10n.t(OrbitL10n.Sessions.projectStatusUnknown)
        }
    }
}

extension SessionProjectMark {
    /// `hint` in one UI language.
    public func localizedHint(_ l10n: OrbitL10n) -> String {
        taskCounts.map { SessionProjectCopy.markProgressHint(title: title, done: $0.done, total: $0.total, l10n: l10n) }
            ?? SessionProjectCopy.markHint(title: title, l10n: l10n)
    }
}

extension SessionOwnerRequestKind {
    /// `rowWord` in one UI language. Nil for a kind this build cannot name.
    func localizedRowWord(_ l10n: OrbitL10n) -> String? {
        switch self {
        case .decision:   return l10n.t(OrbitL10n.Sessions.lineDecisionForYou)
        case .secret:     return l10n.t(OrbitL10n.Sessions.lineKeyNeeded)
        case .manualStep: return l10n.t(OrbitL10n.Sessions.lineStepsForYou)
        case .confirm:    return l10n.t(OrbitL10n.Sessions.lineConfirmForYou)
        case .wikiCreate: return l10n.t(OrbitL10n.Sessions.lineCreateWiki)
        case .landingPolicyChange: return l10n.t(OrbitL10n.Sessions.lineLandingPolicy)
        case .publicPreview: return l10n.t(OrbitL10n.Sessions.linePublicPreview)
        case .unknown:    return nil
        }
    }
}

public enum SessionSectionL10n {
    /// A list section's heading in the UI language. A section's `title` is its identity (the folds,
    /// the scroll target), so it stays English and only what is drawn goes through here.
    public static func title(_ title: String, _ l10n: OrbitL10n) -> String {
        switch title {
        case "Pinned":         return l10n.t(OrbitL10n.Sessions.listSectionPinned)
        case "Needs you":      return l10n.t(OrbitL10n.Common.needsYou)
        case "Working":        return l10n.t(OrbitL10n.Sessions.listSectionWorking)
        case "Today":          return l10n.t(OrbitL10n.Sessions.listToday)
        case "Yesterday":      return l10n.t(OrbitL10n.Sessions.listYesterday)
        case "2–7 days ago":   return l10n.t(OrbitL10n.Sessions.listDays2To7)
        case "8–30 days ago":  return l10n.t(OrbitL10n.Sessions.listDays8To30)
        case "Older":          return l10n.t(OrbitL10n.Sessions.listOlder)
        default:               return title
        }
    }
}
