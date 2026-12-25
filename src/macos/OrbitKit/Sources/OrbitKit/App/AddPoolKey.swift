import Foundation

/// "Add a key" on iOS — a sheet over a shared pool's page, in the web dialog's steps and words: what
/// putting a key in means (with the warning that stays: a key can't be resold, and whoever adds it
/// answers for it), then its name, the key and the monthly limit, then what the pool shows of it — its
/// fingerprint, never the key. The same sheet replaces a key OpenAI refused (web's "Replace key").
/// `SharedPoolCopyParityTests` holds the words to the web source.
public enum AddPoolKey {
    public enum Step: Equatable, Sendable {
        /// What putting a key in means.
        case consent
        /// Name, key, limit — or, replacing a refused key, the key alone.
        case form
        /// It went in: its name and its fingerprint.
        case done(label: String, fingerprint: String)
        /// The same key is in the pool already.
        case duplicate(AddedBy)
    }

    /// Who put in the key a second add was refused over, as the server's refusal names them.
    public struct AddedBy: Equatable, Sendable {
        public let name: String?
        /// The caller did.
        public let you: Bool

        public init(name: String?, you: Bool = false) {
            self.name = name
            self.you = you
        }
    }

    public static func title(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolAddAKey) }
    public static func continueLabel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolContinue) }
    public static func cancel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Common.cancel) }
    public static func submit(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolAddKeyButton) }
    public static func done(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Common.done) }
    public static func close(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Common.close) }
    public static func addAnother(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolAddAnotherKey) }
    public static func consentNext(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolAddKeyConsentNext) }
    public static func formLead(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolAddKeyFormLead) }
    public static func name(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.name) }
    public static func key(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersKeyHeader) }
    public static func limit(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolLimitLabel) }
    public static func limitSuffix(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolLimitSuffix) }
    public static func noLimit(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolNoLimit) }
    public static func leadPrefix(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolAddKeyLeadNativePrefix) }
    public static func keyHintPrefix(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolKeyFieldHintPrefix) }
    public static func keyHintSuffix(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolKeyFieldHintSuffix) }
    public static func doneDetail(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolAddKeyDoneDetail) }

    public static let title = title(OrbitL10n(.en))
    public static let continueLabel = continueLabel(OrbitL10n(.en))
    public static let cancel = cancel(OrbitL10n(.en))
    public static let submit = submit(OrbitL10n(.en))
    public static let done = done(OrbitL10n(.en))
    public static let close = close(OrbitL10n(.en))
    public static let addAnother = addAnother(OrbitL10n(.en))
    public static let consentNext = consentNext(OrbitL10n(.en))
    public static let formLead = formLead(OrbitL10n(.en))
    public static let name = name(OrbitL10n(.en))
    public static let key = key(OrbitL10n(.en))
    public static let limit = limit(OrbitL10n(.en))
    public static let limitPrefix = "$"
    public static let limitSuffix = limitSuffix(OrbitL10n(.en))
    public static let noLimit = noLimit(OrbitL10n(.en))
    public static let keyPlaceholder = "sk-…"

    /// The lead, as two runs — the pool's name is set in bold. The web dialog carries the name in its
    /// title ("Add a key to Team Codex") and says "this pool" here; a sheet's bar has room for less.
    public static let leadPrefix = leadPrefix(OrbitL10n(.en))

    /// One of the three things putting a key in means: a bold claim, then what follows from it.
    public struct Fact: Equatable, Sendable {
        public let lead: String
        public let rest: String
    }

    public static func facts(_ pool: SharedPool, l10n: OrbitL10n = OrbitL10n(.en)) -> [Fact] {
        [
            Fact(lead: l10n.t(OrbitL10n.Settings.poolAddKeyFactEveryoneLead, ["label": .text(pool.label)]),
                 rest: l10n.t(OrbitL10n.Settings.poolAddKeyFactEveryoneRest, ["count": .number(pool.people.count)])),
            Fact(lead: l10n.t(OrbitL10n.Settings.poolAddKeyFactServerLead),
                 rest: l10n.t(OrbitL10n.Settings.poolAddKeyFactServerRest)),
            Fact(lead: l10n.t(OrbitL10n.Settings.poolAddKeyFactTakeOutLead),
                 rest: l10n.t(OrbitL10n.Settings.poolAddKeyFactTakeOutRestNative)),
        ]
    }

    /// The warning that stays: a key isn't to be passed on, and its contributor answers for it.
    public static func risk(_ l10n: OrbitL10n) -> Fact {
        Fact(lead: l10n.t(OrbitL10n.Settings.poolAddKeyRiskLead),
             rest: l10n.t(OrbitL10n.Settings.poolAddKeyRiskRest))
    }
    public static let risk = risk(OrbitL10n(.en))

    /// The Key field's note, around the fingerprint the pool will show for what is typed.
    public static let keyHintPrefix = keyHintPrefix(OrbitL10n(.en))
    public static let keyHintSuffix = keyHintSuffix(OrbitL10n(.en))

    public static func limitHint(_ pool: SharedPool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolLimitHint, ["label": .text(pool.label)])
    }

    /// "wikova-org-1 is in Team Codex".
    public static func doneTitle(label: String, pool: SharedPool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolAddKeyDoneTitle, ["label": .text(label), "pool": .text(pool.label)])
    }
    public static let doneDetail = doneDetail(OrbitL10n(.en))
    /// The key's row as the pool now lists it.
    public static func doneRow(me: String, fingerprint: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolAddKeyDoneRow, ["name": .text(me), "fingerprint": .text(fingerprint)])
    }

    public static func duplicateTitle(_ pool: SharedPool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolAddKeyDupTitle, ["pool": .text(pool.label)])
    }
    public static func duplicateDetail(_ by: AddedBy, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let who = by.you ? l10n.t(OrbitL10n.Settings.poolYouCap) : (by.name ?? l10n.t(OrbitL10n.Settings.poolSomeone))
        return l10n.t(OrbitL10n.Settings.poolAddKeyDupDetail, ["who": .text(who)])
    }

    // MARK: replacing a key OpenAI refused

    public static func replaceTitle(_ key: SharedPoolKey, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolReplaceKeyTitle, ["label": .text(key.label)])
    }
    public static func replaceLead(_ key: SharedPoolKey, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolReplaceKeyLead, ["fingerprint": .text(key.fingerprint), "label": .text(key.label)])
    }
    public static func replaced(_ key: SharedPoolKey, in pool: SharedPool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolReplaceKeyDone, ["label": .text(key.label), "pool": .text(pool.label)])
    }
    /// A replacement that is some other key of the pool's already.
    public static func replaceDuplicate(_ by: AddedBy, pool: SharedPool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let who = by.you ? l10n.t(OrbitL10n.Settings.poolYou) : (by.name ?? l10n.t(OrbitL10n.Settings.poolSomeone))
        return l10n.t(OrbitL10n.Settings.poolReplaceKeyDup, ["pool": .text(pool.label), "who": .text(who)])
    }

    // MARK: working it out

    /// What the pool will show of what is typed (web's `maskTyped`): `sk-…` and its last four characters.
    public static func fingerprint(of typed: String) -> String {
        "sk-…" + typed.trimmingCharacters(in: .whitespacesAndNewlines).suffix(4)
    }

    /// The limit field keeps digits only: whole dollars.
    public static func limitDigits(_ typed: String) -> String { typed.filter(\.isASCIIDigit) }

    /// The limit as the server takes it: whole dollars, or nil for none.
    public static func shareCap(_ typed: String) -> Int? { Int(typed) }

    /// Whether the form can be sent: a name and a key.
    public static func canSubmit(name: String, key: String) -> Bool {
        !name.trimmingCharacters(in: .whitespaces).isEmpty
            && !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// How sending a key went.
    public enum Outcome: Equatable, Sendable {
        /// It went in: the pool as it now stands.
        case added(SharedPool)
        /// It is in the pool already.
        case duplicate(AddedBy)
        /// Refused for another reason, in the server's words — a key of the wrong shape, say.
        case refused(String)
    }

    /// The server's code for a key that is in the pool already.
    public static let duplicateCode = "POOL_KEY_DUPLICATE"

    /// A failed send, read: the duplicate refusal carries who put the key in (`addedBy`); anything else
    /// is its reason, as one sentence.
    public static func outcome(of error: Error) -> Outcome {
        guard APIClient.refusalCode(error) == duplicateCode else {
            return .refused(APIClient.failureReason(error))
        }
        var by = AddedBy(name: nil)
        if case APIError.http(_, let body) = error, let data = body?.data(using: .utf8),
           let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
           let addedBy = object["addedBy"] as? [String: Any] {
            by = AddedBy(name: addedBy["name"] as? String, you: addedBy["you"] as? Bool ?? false)
        }
        return .duplicate(by)
    }

    /// The key a send just put in: the one in `after` that wasn't in `before`.
    public static func added(before: SharedPool, after: SharedPool) -> SharedPoolKey? {
        let old = Set(before.keys.map { PublicID.storageKey($0.id) })
        return after.keys.first { !old.contains(PublicID.storageKey($0.id)) }
    }
}

private extension Character {
    var isASCIIDigit: Bool { ("0"..."9").contains(self) }
}
