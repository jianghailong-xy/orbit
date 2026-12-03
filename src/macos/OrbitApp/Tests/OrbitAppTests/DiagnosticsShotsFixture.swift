import Foundation
import OrbitKit

/// The server's JSON for the three surfaces of a guard's diagnostic commands (docs/condition-triggers-design.md §7), shared by the
/// macOS frames (DiagnosticsShotsTests) and the iPhone Simulator frames the probe branch draws from the same file.
enum DiagnosticsShotsFixture {
    static let rule = """
    {"kind":"WHEN","conditionId":"c-guard","runsPerWeek":3,"condition":{"text":"Raw used above 90%",
     "command":"ceph df -f json | jq .stats.total_used_raw_ratio","compare":{"op":"GT","value":90},"holdSeconds":600,
     "rearm":{"op":"LT","value":85},"intervalSeconds":300,"unit":"%","timeoutSeconds":20,"repeatSeconds":null},
     "diagnosticCommands":["ceph -s","ceph osd df"]}
    """
    static let lines = """
    {"runsIn":{"workspaceId":"a1","workspaceName":"HPC","engine":"claude"},"may":{"accessLevel":"CHECK_ONLY"},
     "costs":{"runsPerWeek":3,"runLimitMinutes":30}}
    """
    static let createCard = """
    {"id":"q-cap","kind":"CREATE","state":"PENDING","askedBy":"SESSION","createdAt":"2026-11-22T11:55:00Z",
     "title":"Ceph capacity guard","readBack":"Whenever Ceph's raw use goes above 90%, I look at what is using the space.",
     "when":{"rule":\(rule),"condition":{"text":"Raw used above 90% for 10 min",
       "detail":"Fires again only after it drops below 85%. Checked every 5 min on workstation-gpu, no model.",
       "command":"ceph df -f json | jq .stats.total_used_raw_ratio",
       "diagnostics":{"label":"Its runs may run","commands":["ceph -s","ceph osd df"]}}},
     "runsIn":{"workspaceId":"a1","workspaceName":"HPC","engine":"claude"},"may":{"accessLevel":"CHECK_ONLY"},
     "costs":{"runsPerWeek":3,"runLimitMinutes":30},"today":{"key":"below-90","summary":"6.9%. Nothing to report."}}
    """
    static let widenCard = """
    {"id":"q-diag","kind":"UPDATE","state":"PENDING","askedBy":"SESSION","scheduleId":"s-guard",
     "createdAt":"2026-11-22T11:58:00Z","title":"Ceph capacity guard","proposed":{"rule":\(rule)},
     "envelope":{"widens":["DIAGNOSTIC_COMMANDS"],"now":\(lines),"asked":\(lines)}}
    """
    static let run = """
    {"id":"r-1","scheduleId":"s-guard","plannedAt":"2026-11-21T03:12:00.000Z","startedAt":"2026-11-21T03:12:20.000Z",
     "trigger":"CONDITION","state":"CHANGED","refusedCommands":["ceph osd purge 3","rm -rf /var/lib/ceph"]}
    """

    static func decode<T: Decodable>(_ type: T.Type, _ json: String) -> T {
        try! JSONDecoder().decode(type, from: Data(json.utf8))
    }
    /// The schedule as approved: no diagnostic commands yet; the proposed rule in `widenCard` carries the two a session adds.
    static var schedule: ScheduleView {
        let approved = rule.replacingOccurrences(of: "[\"ceph -s\",\"ceph osd df\"]", with: "[]")
        return ScheduleView(id: "s-guard", title: "Ceph capacity guard", rule: decode(ScheduleRule.self, approved), timezone: "UTC",
                     workspaceId: "a1", accessLevel: "CHECK_ONLY")
    }
}
