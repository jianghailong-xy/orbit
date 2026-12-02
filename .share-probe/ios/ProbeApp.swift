import SwiftUI
import OrbitKit

// TEMPORARY evidence probe (never merged). The real ShareView and ShareModel (copied in by run.sh) as an app's
// only screen, photographed with `simctl io screenshot`.
@main
struct ShareShotApp: App {
    @State private var model = ShareModel(container: ProbeSeed.container())

    var body: some Scene {
        WindowGroup {
            ShareView(model: model, onCancel: {}, onDone: {})
                .task { await model.load(ProbeSeed.shared()) }
        }
    }
}
