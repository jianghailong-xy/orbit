import Foundation

/// Parses a `landing_submit_candidate` tool call in the Coordinator's conversation so the client
/// can render the inline live Landing Card directly under the call (docs/design/agent-first-landing.md §11.3).
public struct LandingCandidateCall: Equatable, Sendable {
    public static let toolNames: Set<String> = [
        "mcp__orbit__landing_submit_candidate",
        "orbit__landing_submit_candidate",
        "landing_submit_candidate",
    ]

    public let projectId: String
    public let candidateId: String?
    public let landingId: String?
    public let landingSessionId: String?
    public let upstreamRef: String
    public let taskCount: Int
    public let note: String?
    public let initialState: ProjectLandingCandidateState

    public init(projectId: String, candidateId: String? = nil, landingId: String? = nil,
                landingSessionId: String? = nil, upstreamRef: String = "refs/heads/main",
                taskCount: Int = 0, note: String? = nil,
                initialState: ProjectLandingCandidateState = .preparing) {
        self.projectId = projectId
        self.candidateId = candidateId
        self.landingId = landingId
        self.landingSessionId = landingSessionId
        self.upstreamRef = upstreamRef
        self.taskCount = taskCount
        self.note = note
        self.initialState = initialState
    }

    public static func isToolName(_ name: String) -> Bool {
        toolNames.contains(name)
    }

    /// Parse a `landing_submit_candidate` call from its tool `name`, `input`, and optional JSON `result`.
    public static func parse(name: String, input: JSONValue, result: String?) -> LandingCandidateCall? {
        guard isToolName(name) else { return nil }
        let inputProjectId = input["projectId"]?.stringValue ?? ""
        let inputTaskIds: [String] = {
            if case .array(let arr)? = input["taskIds"] {
                return arr.compactMap(\.stringValue)
            }
            return []
        }()
        let inputCommitCount: Int = {
            if case .array(let arr)? = input["commits"] { return arr.count }
            return 0
        }()
        let inputNote = input["note"]?.stringValue

        var candidateId: String? = nil
        var landingId: String? = nil
        var landingSessionId: String? = nil
        var upstreamRef = "refs/heads/main"
        var taskCount = max(inputTaskIds.count, inputCommitCount)
        var projectId = inputProjectId
        var state: ProjectLandingCandidateState = .preparing

        if let result, let data = result.data(using: .utf8),
           let obj = try? JSONDecoder().decode([String: JSONValue].self, from: data) {
            // Support both direct payload and `{ ok, entity/result }` wrapped shapes.
            let body: [String: JSONValue]
            if case .object(let nested)? = obj["entity"] {
                body = nested
            } else if case .object(let nested)? = obj["result"] {
                body = nested
            } else {
                body = obj
            }
            candidateId = body["candidateId"]?.stringValue ?? body["id"]?.stringValue
            landingId = body["landingId"]?.stringValue
            landingSessionId = body["landingSessionId"]?.stringValue
            if let ref = body["upstreamRef"]?.stringValue, !ref.isEmpty {
                upstreamRef = ref
            }
            if let pid = body["projectId"]?.stringValue, !pid.isEmpty {
                projectId = pid
            }
            if case .array(let src)? = body["sourceTaskIds"], !src.isEmpty {
                taskCount = src.count
            }
            if let rawState = body["state"]?.stringValue,
               let parsedState = ProjectLandingCandidateState(rawValue: rawState) {
                state = parsedState
            }
        } else if let result {
            // The server clips a long result to a preview (`truncate-payload.ts`), and the receipt of a
            // landing of a dozen tasks is longer than that: no JSON, but its ids are in the first lines.
            candidateId = clippedField("candidateId", in: result)
            landingId = clippedField("landingId", in: result)
            landingSessionId = clippedField("landingSessionId", in: result)
        }

        guard !projectId.isEmpty || candidateId != nil else { return nil }
        return LandingCandidateCall(
            projectId: projectId,
            candidateId: candidateId,
            landingId: landingId,
            landingSessionId: landingSessionId,
            upstreamRef: upstreamRef,
            taskCount: taskCount,
            note: inputNote,
            initialState: state)
    }

    /// One string field of a JSON object whose end was cut off; nil for text that is no object, such as
    /// a refusal's words.
    private static func clippedField(_ name: String, in result: String) -> String? {
        guard result.drop(while: \.isWhitespace).first == "{",
              let match = result.range(of: "\"\(name)\"\\s*:\\s*\"[^\"]+\"", options: .regularExpression)
        else { return nil }
        return result[match].dropLast().split(separator: "\"").last.map(String.init)
    }

    /// The `landing_submit_candidate` tool-call item in `items` whose parsed result names
    /// `candidateID` (comparing UUID and Base62 spellings canonically). Nil when no call in `items`
    /// matches — for example, when that turn lies on an earlier history page.
    public static func mountedItemID(candidateID: String, in items: [TranscriptItem]) -> String? {
        guard !candidateID.isEmpty else { return nil }
        let target = PublicID.storageKey(candidateID)
        for item in items.reversed() {
            guard case .toolCall(let card) = item, isToolName(card.name),
                  let call = parse(name: card.name, input: card.input, result: card.result),
                  let id = call.candidateId, !id.isEmpty
            else { continue }
            if PublicID.storageKey(id) == target { return item.id }
        }
        return nil
    }

    /// The `landing_submit_candidate` tool-call item in `items` that claims `candidate` — matching
    /// either the candidate's own id or the candidate it caught up from (`catchUpFromId`, matching
    /// web's `isActiveCandidateClaimed`), or one of the `ancestors` before that, nearest first.
    public static func mountedItemID(for candidate: ProjectLandingCandidate,
                                     ancestors: [String] = [],
                                     in items: [TranscriptItem]) -> String? {
        if let direct = mountedItemID(candidateID: candidate.id, in: items) { return direct }
        for origin in [candidate.catchUpFromId].compactMap({ $0 }) + ancestors {
            if let mounted = mountedItemID(candidateID: origin, in: items) { return mounted }
        }
        return nil
    }
}
