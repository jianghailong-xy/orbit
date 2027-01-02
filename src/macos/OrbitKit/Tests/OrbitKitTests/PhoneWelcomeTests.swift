import Foundation
import XCTest
@testable import OrbitKit

/// What an iPhone shows a new account (docs/mocks/iphone-welcome-redesign, board 03).
final class PhoneWelcomeTests: XCTestCase {
    private func step(_ cloud: Welcome.Read, offered: Bool = false, _ sessions: Welcome.Read, new: Bool = true) -> Welcome.PhoneStep {
        Welcome.phoneStep(cloud: cloud, cloudOffered: offered, sessions: sessions, isNew: new)
    }

    func testAComputerIsAskedForOnlyOnceBothReadsSaidThereIsNone() {
        XCTAssertEqual(step(.answered, .answered), .connect)
        XCTAssertEqual(step(.unread, .answered), .checking)
        XCTAssertEqual(step(.answered, .unread), .checking)
        XCTAssertEqual(step(.unread, .unread), .checking)
    }

    /// `newAccount` and the managed display are both false or nil after a failed read, so neither may decide.
    func testAFailedReadIsSaidToHaveFailed() {
        XCTAssertEqual(step(.failed, .answered), .failed)
        XCTAssertEqual(step(.answered, .failed, new: false), .failed)
        XCTAssertEqual(step(.failed, .unread), .failed)
    }

    func testOrbitCloudOrAnEarlierSessionLeadsToTheMachines() {
        XCTAssertEqual(step(.answered, offered: true, .answered), .machines)
        XCTAssertEqual(step(.answered, offered: true, .failed, new: false), .machines)
        XCTAssertEqual(step(.failed, .answered, new: false), .machines)
    }

    func testTheFirstFoldersAreNamesTheServerTakes() {
        XCTAssertEqual(Welcome.firstFolders.first, "my-first-project")
        XCTAssertEqual(Set(Welcome.firstFolders).count, 5)
        XCTAssertTrue(Welcome.firstFolders.allSatisfy(MachineSetup.isValidNewFolder))
    }

    /// The web's `modelStepDone`: three reasons are a model of the account's own.
    func testTheTrialReadSaysWhetherTheAccountHasAModel() throws {
        func read(_ json: String) throws -> Bool { try JSONDecoder().decode(FreeModelTrial.self, from: Data(json.utf8)).hasModel }
        for reason in ["ENGINE_SIGNED_IN", "MODEL_KEY", "ACCOUNT_POOL"] {
            XCTAssertTrue(try read("{\"eligible\":false,\"reason\":\"\(reason)\"}"), reason)
        }
        XCTAssertFalse(try read("{\"eligible\":false,\"reason\":\"MANAGED_RUNNER\"}"))
        XCTAssertFalse(try read("{\"eligible\":true,\"reason\":null}"))
    }
}
