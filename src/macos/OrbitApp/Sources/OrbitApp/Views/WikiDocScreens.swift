import SwiftUI
import OrbitKit

// The screens of the Wiki's documents and its plan (criterion 10 revised, criterion 11): each reads
// `AppModel.wiki`, mounts one of `WikiDocView.swift`'s or `WikiPlanView.swift`'s pages over what it read, and
// decides where a press goes — pushed onto the Wiki section's stack, which the three-column shells' detail
// pane shows the top of. The pages themselves know neither.

extension AppModel {
    /// The workspace the space's maintenance reads the repository from, as this client holds it.
    private var wikiMaintenanceAgent: Agent? { wikiMaintenanceAgent(of: wiki?.currentSpace) }

    private func wikiMaintenanceAgent(of space: WikiSpace?) -> Agent? {
        guard let id = space?.settings?.maintenance?.workspaceId else { return nil }
        return agents?.items.first { PublicID.storageKey($0.id) == PublicID.storageKey(id) }
    }

    /// The runner a plan job would run on: the maintenance workspace's.
    var wikiMaintenanceRunnerID: String? { wikiMaintenanceAgent?.runnerId }

    /// Whether that runner is online — nil when unknown. A job whose run has not started on a runner that is
    /// offline is held (owner's call 2026-09-29), as the web's `useWikiMaintenanceWhere` reads it.
    var wikiMaintenanceRunnerOnline: Bool? { wikiMaintenanceRunnerOnline(of: wiki?.currentSpace) }

    /// The same of any space: Activity says what waits in the other spaces' plans too.
    func wikiMaintenanceRunnerOnline(of space: WikiSpace?) -> Bool? {
        guard let runner = wikiMaintenanceAgent(of: space)?.runnerId, let online = agents?.runnerOnline else { return nil }
        return online.first { PublicID.storageKey($0.key) == PublicID.storageKey(runner) }?.value
    }

    /// Every workspace as Set up maintenance and Create wiki offer it, as the web's `useWikiWorkspaceChoices` reads them.
    var wikiWorkspaceChoices: [WikiStartLogic.WorkspaceChoice] {
        guard let agents else { return [] }
        return WikiStartLogic.choices(agents.items, runnerNames: agents.runnerNames, runnerOnline: agents.runnerOnline)
    }

    /// A workspace's name and runner, when this client holds it.
    func wikiWorkspaceLabel(_ id: String?) -> String? {
        guard let agents else { return nil }
        return WikiStartLogic.workspaceLabel(id, agents: agents.items, runnerNames: agents.runnerNames)
    }

    /// Whether the workspaces are still on their first read: until they are in, nothing is said of what they are on.
    var wikiWorkspacesLoading: Bool {
        guard let agents else { return true }
        return agents.items.isEmpty && !agents.loadState.hasLoaded
    }
}

// MARK: - a document

/// One document of the confirmed plan, read by its slug; a 404 is a document the plan does not have.
struct WikiDocScreen: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    /// A wide shell: a footnote's task opens over the document (owner decision 2026-11-12).
    @Environment(\.opensTasksOverPage) private var opensTasksOverPage
    let address: WikiDocAddress
    /// How a footnote's source navigates. The phone's stack pushes the task over the document, so the
    /// back swipe returns to the sentence it was cited under; the wide shells open it over the page
    /// instead (owner decision 2026-11-12).
    var rowNavigation: SessionRowNavigation = .selection

    @State private var contentsShown = false
    /// When the reader last looked at this document before this visit — or, on a first one, when it began: a section
    /// written since wears Updated (contract `docs.versions.reads.doc`).
    @State private var seen: Double = 0

    var body: some View {
        if let wiki = model.wiki {
            Group {
                if let doc = wiki.docs[address.slug] {
                    WikiDocPage(doc: doc, github: WikiDocLogic.githubRepo(wiki.currentSpace?.repoUrlNorm), written: written(wiki),
                                summaries: summaries(wiki), section: address.section, actions: actions(doc),
                                seen: seen, added: added(doc), quoted: quoted(doc),
                                would: model.wikiChat?.wouldRewrite ?? [], underSheet: model.wikiChat?.asSheet ?? false)
                        // The sections written since the reader looked: their versions, for the new sentences' line.
                        .task(id: updatedSections(doc)) { await loadVersions(doc) }
                } else if wiki.missingDocs.contains(address.slug) {
                    ContentUnavailableView(WikiCopy.title(l10n), systemImage: AppSection.wiki.systemImage,
                                           description: Text(l10n.t(OrbitL10n.Wiki.docNotInPlan)))
                } else if wiki.failedDocs.contains(address.slug) {
                    ContentUnavailableView {
                        Label(l10n.t(OrbitL10n.Wiki.docLoadFailed), systemImage: AppSection.wiki.systemImage)
                    } description: {
                        Text(l10n.t(OrbitL10n.Wiki.checkConnection))
                    } actions: {
                        Button(l10n.t(OrbitL10n.Common.retry)) { Task { await wiki.loadDoc(address.slug) } }
                    }
                } else {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            // Leaving moves the stamp too, so what was seen here is not news next time (the web's `writeWikiSeen`).
            .onDisappear { leaveSeen(wiki) }
            .task {
                moveSeen(wiki)
                await wiki.loadDoc(address.slug)
                await wiki.loadDocsDirectory()
                if wiki.entries.isEmpty { await wiki.loadEntries() }
            }
            .refreshable { await wiki.loadDoc(address.slug) }
            .sheet(isPresented: $contentsShown) {
                WikiContentsScreen(at: .doc(slug: address.slug)) { pick in wikiGo(model, pick) }
            }
        } else {
            ProgressView()
        }
    }

    /// How many of the plan's documents are written, for a document not written yet.
    private func written(_ wiki: WikiModel) -> (written: Int, total: Int)? {
        guard let directory = wiki.docsDirectory, directory.plan != nil, let docs = directory.docs else { return nil }
        return (docs.written, docs.total)
    }

    /// The space's newest entries, by id: the summaries under the entries the quotes came through.
    private func summaries(_ wiki: WikiModel) -> [String: String] {
        var out: [String: String] = [:]
        for entry in wiki.entries { if let summary = entry.summary { out[PublicID.storageKey(entry.id)] = summary } }
        return out
    }

    private func actions(_ doc: WikiDoc) -> WikiDocActions {
        let chat = model.wikiChat
        let space = model.wiki?.currentSpace
        var ask: ((WikiChatAskRequest) -> Void)?
        var seeChanges: ((WikiDocSection) -> Void)?
        if let chat, let space {
            ask = { request in chat.ask(request, spaceID: space.id) }
            // Updated beside a section opens See changes on the write it names.
            seeChanges = { section in
                let place = WikiChatLogic.place(doc: doc.number ?? doc.slug, section: "\(section.number ?? 0)")
                chat.seeChanges = WikiChatSeeChanges(spaceID: space.id, sections: [.init(
                    docSlug: doc.slug, sectionKey: section.key, place: place, versionID: section.change?.versionId)], draftID: nil)
            }
        }
        return WikiDocActions(
            openEntry: { id in model.push(.wikiEntry(entryID: id)) },
            openDoc: { slug in model.push(.wikiDoc(slug: slug, section: nil)) },
            openBrowse: { model.push(.wikiBrowse) },
            openContents: {
                if foldChat() {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { contentsShown = true }
                } else {
                    contentsShown = true
                }
            },
            openSource: { target in open(target) },
            ask: ask,
            seeChanges: seeChanges,
            sectionInView: { key in
                if let wiki = model.wiki { wiki.activeDocSection = (slug: doc.slug, key: key) }
                guard let chat, let space, let section = doc.sections?.first(where: { $0.key == key }) else { return }
                let place = WikiChatLogic.place(doc: doc.number ?? doc.slug, section: "\(section.number ?? 0)")
                chat.follow(spaceID: space.id, page: .doc(docSlug: doc.slug, sectionKey: key, label: place))
            },
            foldChat: foldChat)
    }

    /// The wiki chat's sheet folds away before a sheet over the page opens: a phone shows one sheet at a time, and
    /// the third column beside the page on an iPad or a Mac is not a sheet.
    private func foldChat() -> Bool {
        model.wikiChat?.foldForSheet() ?? false
    }

    /// The reader opened the document: the stamp from before this visit is what Updated reads, and the stamp moves to
    /// now — on a first visit, now is the mark's start, so only what is rewritten while it is open is marked.
    private func moveSeen(_ wiki: WikiModel) {
        guard let slug = wiki.currentSpace?.slug else { return }
        let key = WikiChatLogic.seenKey(space: slug, doc: address.slug)
        let now = Date().timeIntervalSince1970
        let stored = UserDefaults.standard.double(forKey: key)
        seen = stored > 0 ? stored : now
        UserDefaults.standard.set(now, forKey: key)
    }

    private func leaveSeen(_ wiki: WikiModel) {
        if wiki.activeDocSection?.slug == address.slug { wiki.activeDocSection = nil }
        guard let slug = wiki.currentSpace?.slug else { return }
        UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: WikiChatLogic.seenKey(space: slug, doc: address.slug))
    }

    /// The sentences of this document the chat's composer quotes.
    private func quoted(_ doc: WikiDoc) -> Set<String> {
        guard let quote = model.wikiChat?.attachments.quote, quote.docSlug == doc.slug else { return [] }
        return Set(quote.sentenceIds)
    }

    /// The sections that wear Updated: written since the reader looked.
    private func updatedSections(_ doc: WikiDoc) -> [String] {
        (doc.sections ?? []).filter { WikiChatLogic.sectionUpdated($0.change, seen: seen) }.map(\.key)
    }

    private func loadVersions(_ doc: WikiDoc) async {
        guard let chat = model.wikiChat, let space = model.wiki?.currentSpace else { return }
        for key in updatedSections(doc) { await chat.loadVersions(spaceID: space.id, slug: doc.slug, key: key) }
    }

    /// The sentences each Updated section's latest rewrite added: the version that rewrite kept, compared with now.
    private func added(_ doc: WikiDoc) -> [String: Set<String>] {
        guard let chat = model.wikiChat, let space = model.wiki?.currentSpace else { return [:] }
        var out: [String: Set<String>] = [:]
        for section in doc.sections ?? [] where WikiChatLogic.sectionUpdated(section.change, seen: seen) {
            guard let change = section.change,
                  let version = chat.versions(spaceID: space.id, slug: doc.slug, key: section.key)?.versions
                    .first(where: { $0.id == change.versionId }) else { continue }
            out[section.key] = Set(version.rows.filter { $0.op == .added }.map { WikiDocPage.sentenceKey($0.text) })
        }
        return out
    }

    /// A footnote's one button: the session at the quoted record (the deep link criterion 10 rests on),
    /// the task, the session, the project — or the repository's host, at the commit the run read it at.
    private func open(_ target: WikiDocLogic.OpenTarget) {
        switch target {
        case .sessionRecord(let session, let record):
            if !model.openOrbitLink(SessionRecordLink.url(session: session, record: record)) {
                model.open(.session(id: PublicID.toPublic(session)))
            }
        // A task opens over the document it was cited under: pushed on the phone's stack, so back
        // returns to the footnote; over the document as the wide shells' panel elsewhere (owner
        // decision 2026-11-12).
        case .task(let id):
            if rowNavigation == .push { model.push(.taskDetail(taskID: PublicID.toPublic(id))) }
            else { model.open(.task(id: PublicID.toPublic(id)), overPage: opensTasksOverPage) }
        case .session(let id):  model.open(.session(id: PublicID.toPublic(id)))
        case .project(let id):  model.open(.project(id: PublicID.toPublic(id)))
        case .external(let url): model.openExternal(url)
        }
    }
}

// MARK: - the plan

/// What an Edit sheet is open on: a document, or one of its sections.
private struct WikiPlanEditTarget: Identifiable, Equatable {
    let slug: String
    let section: Int?
    var id: String { "\(slug):\(section.map(String.init) ?? "-")" }
}

/// The plan page, a document of it, or a section of that, over the model's plan read — and every write the
/// owner makes from them: Draft plan, Redraft…, Start over…, Confirm plan, Edit, and a change's Accept and Reject.
struct WikiPlanScreen: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let address: WikiPlanAddress

    @State private var contentsShown = false
    @State private var redrafting = false
    /// The version Start over… asks about, while its confirmation is up.
    @State private var startingOver: Int?
    @State private var editing: WikiPlanEditTarget?
    @State private var refused: [String: [WikiPlanGateError]] = [:]
    @State private var notice: String?
    @State private var noticeTitle = ""

    var body: some View {
        if let wiki = model.wiki {
            content(wiki)
                .task {
                    await wiki.loadPlan()
                    await wiki.loadDocsDirectory()
                    if let version = address.version { await wiki.loadPlanVersion(version) }
                }
                .refreshable { await wiki.loadPlan() }
                .sheet(isPresented: $contentsShown) {
                    WikiContentsScreen(at: .plan) { pick in wikiGo(model, pick) }
                }
                .sheet(isPresented: $redrafting) { redraftSheet(wiki) }
                .sheet(item: $editing) { target in editSheet(wiki, target) }
                .alert(WikiPlanCopy.startOverTitle(l10n), isPresented: Binding(get: { startingOver != nil }, set: { if !$0 { startingOver = nil } })) {
                    Button(WikiPlanCopy.cancel(l10n), role: .cancel) { startingOver = nil }
                    Button(WikiPlanCopy.startOverGo(l10n)) { Task { _ = await redraft(wiki, nil, failure: WikiCopy.planRedraftFailed(l10n)) } }
                } message: {
                    Text(startingOver.map({ WikiPlanCopy.startOverText($0, l10n: l10n) }) ?? "")
                }
                .alert(noticeTitle, isPresented: Binding(get: { notice != nil }, set: { if !$0 { notice = nil } })) {
                    Button(l10n.t(OrbitL10n.Common.ok), role: .cancel) { notice = nil }
                } message: {
                    Text(notice ?? "")
                }
        } else {
            ProgressView()
        }
    }

    @ViewBuilder
    private func content(_ wiki: WikiModel) -> some View {
        if let state = wiki.plan {
            let shown = self.shown(state, wiki)
            if let slug = address.doc {
                if let shown, let doc = shown.docs.first(where: { $0.slug == slug }) {
                    let canEdit = (shown.status == .draft || shown.status == .confirmed)
                        && WikiPlanLogic.newest(state)?.version == shown.version && doc.stored != nil
                    if let index = address.section {
                        if index < doc.sections.count {
                            WikiPlanSectionPage(shown: shown, doc: doc, index: index, canEdit: canEdit, actions: actions(wiki))
                        } else {
                            ContentUnavailableView(WikiPlanCopy.title(l10n), systemImage: "list.bullet.rectangle",
                                                   description: Text(l10n.t(OrbitL10n.Wiki.sectionNotInDoc)))
                        }
                    } else {
                        WikiPlanDocPage(shown: shown, doc: doc, canEdit: canEdit, actions: actions(wiki))
                    }
                } else if shown == nil {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    ContentUnavailableView(WikiPlanCopy.title(l10n), systemImage: "list.bullet.rectangle",
                                           description: Text(l10n.t(OrbitL10n.Wiki.docNotInPlanVersion)))
                }
            } else {
                page(state, shown: shown, wiki)
            }
        } else if wiki.planMissing {
            ContentUnavailableView(WikiPlanCopy.title(l10n), systemImage: "list.bullet.rectangle", description: Text(WikiPlanCopy.none(l10n)))
        } else if wiki.planState.lastLoadFailed {
            ContentUnavailableView {
                Label(l10n.t(OrbitL10n.Wiki.planLoadFailed), systemImage: "list.bullet.rectangle")
            } description: {
                Text(l10n.t(OrbitL10n.Wiki.checkConnection))
            } actions: {
                Button(l10n.t(OrbitL10n.Common.retry)) { Task { await wiki.loadPlan() } }
            }
        } else {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func page(_ state: WikiPlanState, shown: WikiPlanLogic.Shown?, _ wiki: WikiModel) -> some View {
        let failed = WikiPlanLogic.failedJob(state)
        let inForce = shown?.status == .confirmed && state.confirmed?.version == shown?.version
        let online = model.wikiMaintenanceRunnerOnline
        let card = WikiPlanLogic.jobCard(state.job, now: Date(), runnerOnline: online,
                                         failed: failed.map { job -> (job: WikiPlanJob, state: WikiPlanState) in (job, state) },
                                         inForce: inForce, directory: wiki.docsDirectory)
        let rows = WikiPlanLogic.versionRows(wiki.planVersions, l10n: l10n, reader: model.teamReader)
        return WikiPlanPage(state: state, shown: shown, base: shown.flatMap { WikiPlanLogic.base(of: $0, in: state) }, versions: rows,
                            jobCard: card, written: written(wiki),
                            busy: wiki.busy, refused: refused, actions: actions(wiki))
    }

    /// The version asked for, as the web's page reads it: none is the one shown first; the draft and the
    /// version in force are the read's own; any other is read whole.
    private func shown(_ state: WikiPlanState, _ wiki: WikiModel) -> WikiPlanLogic.Shown? {
        guard let asked = address.version else { return WikiPlanLogic.defaultShown(state) }
        if let draft = state.draft, draft.version == asked { return WikiPlanLogic.fromVersion(draft) }
        if let confirmed = state.confirmed, confirmed.version == asked { return WikiPlanLogic.fromVersion(confirmed) }
        return wiki.planVersionReads[asked].map(WikiPlanLogic.fromVersion)
    }

    private func written(_ wiki: WikiModel) -> (written: Int, total: Int)? {
        guard let directory = wiki.docsDirectory, directory.plan != nil, let docs = directory.docs else { return nil }
        return (docs.written, docs.total)
    }

    private func actions(_ wiki: WikiModel) -> WikiPlanActions {
        WikiPlanActions(
            draft: { Task { _ = await redraft(wiki, nil) } },
            redraft: { redrafting = true },
            startOver: { version in startingOver = version },
            confirm: { version in Task { await confirm(wiki, version) } },
            pickVersion: { version in model.nav.replaceTop(with: .wikiPlan(version: version)) },
            openDoc: { slug in model.push(.wikiPlanDoc(slug: slug, version: address.version)) },
            openSection: { slug, index in model.push(.wikiPlanSection(slug: slug, index: index, version: address.version)) },
            editDoc: { slug in editing = WikiPlanEditTarget(slug: slug, section: nil) },
            editSection: { slug, index in editing = WikiPlanEditTarget(slug: slug, section: index) },
            accept: { proposal, edit in Task { await accept(wiki, proposal, edit: edit) } },
            reject: { proposal in Task { await reject(wiki, proposal) } },
            openRun: { id in model.openFromConversation(.session(PublicID.toPublic(id)), overConsole: false) },
            openSettings: { model.push(.wikiSettings) },
            openRunners: { if let runner = model.wikiMaintenanceRunnerID { model.route(to: .runner(runner)) } },
            openContents: { contentsShown = true },
            openEntry: { id in model.push(.wikiEntry(entryID: id)) })
    }

    // MARK: the writes

    /// Draft plan, Start over…, or Redraft… with the owner's words. True once the server took it.
    private func redraft(_ wiki: WikiModel, _ words: String?, failure: String? = nil) async -> Bool {
        let answer = await wiki.redraftPlan(instructions: words)
        if let refusal = answer.refusal {
            noticeTitle = failure ?? WikiCopy.planDraftFailed(l10n)
            notice = refusal
            return false
        }
        model.showToast(answer.created ? WikiPlanCopy.redraftAsked(l10n) : WikiPlanCopy.redraftAlready(l10n))
        return true
    }

    private func confirm(_ wiki: WikiModel, _ version: Int) async {
        switch await wiki.confirmPlan(version: version) {
        case .done(let confirmed):
            model.showToast(WikiPlanCopy.confirmed(confirmed, l10n: l10n))
            if address.version != nil && address.doc == nil { model.nav.replaceTop(with: .wikiPlan(version: nil)) }
        case .refused(let errors):
            noticeTitle = WikiCopy.planConfirmFailed(l10n)
            notice = errors.map { "\($0.path) \($0.message)" }.joined(separator: "\n")
        case .failed(let message):
            noticeTitle = WikiCopy.planConfirmFailed(l10n)
            notice = message
        }
    }

    /// Accept: with no other draft waiting, one press accepts and confirms — two requests, the second only
    /// once the gate passed the first; with a draft waiting, it adds the change to a new draft. Edit accepts
    /// only, and opens the new draft's document to edit.
    private func accept(_ wiki: WikiModel, _ proposal: WikiPlanProposal, edit: Bool) async {
        guard let state = wiki.plan else { return }
        refused[proposal.id] = nil
        let answer = await wiki.acceptPlanProposal(proposal.id, confirm: WikiPlanLogic.acceptConfirms(state) && !edit)
        switch answer.accepted {
        case .done(let version):
            model.showToast(answer.confirmed ? WikiPlanCopy.confirmed(version, l10n: l10n) : WikiPlanCopy.changeAdded(version, l10n: l10n))
            if address.version != nil && address.doc == nil { model.nav.replaceTop(with: .wikiPlan(version: nil)) }
            if edit, let slug = proposal.change?.doc.slug { editing = WikiPlanEditTarget(slug: slug, section: nil) }
        case .refused(let errors):
            refused[proposal.id] = errors
        case .failed(let message):
            noticeTitle = edit ? WikiCopy.changeEditFailed(l10n) : WikiCopy.changeAcceptFailed(l10n)
            notice = message
        }
    }

    private func reject(_ wiki: WikiModel, _ proposal: WikiPlanProposal) async {
        if let message = await wiki.rejectPlanProposal(proposal.id) {
            noticeTitle = WikiCopy.changeRejectFailed(l10n)
            notice = message
        } else {
            model.showToast(WikiPlanCopy.changeRejected(l10n))
        }
    }

    /// An edit, in the draft's shape. Nil once the server took it, else what to show in the sheet.
    private func save(_ wiki: WikiModel, _ request: WikiPlanEditRequest) async -> [String]? {
        switch await wiki.editPlan(request) {
        case .done(let version):
            model.showToast(WikiPlanCopy.draftSaved(version, l10n: l10n))
            return nil
        case .refused(let errors):
            return errors.map { "\($0.path) \($0.message)" }
        case .failed(let message):
            return [message]
        }
    }

    // MARK: the sheets

    @ViewBuilder
    private func redraftSheet(_ wiki: WikiModel) -> some View {
        if let state = wiki.plan {
            let newest = WikiPlanLogic.newest(state)
            let protected = newest.map { WikiPlanLogic.fromVersion($0).docs.filter(\.protected).map(\.number) } ?? []
            WikiPlanRedraftSheet(state: state,
                                 note: WikiPlanCopy.redraftNote(from: newest.map { version -> (version: Int, inForce: Bool) in
                                     (version.version, version.status == .confirmed)
                                 }),
                                 protectedDocs: protected) { words in await redraft(wiki, words, failure: WikiCopy.planRedraftFailed(l10n)) }
        }
    }

    /// Edit a document, or one of its sections, of the newest version — the draft waiting, else the one in force.
    @ViewBuilder
    private func editSheet(_ wiki: WikiModel, _ target: WikiPlanEditTarget) -> some View {
        if let state = wiki.plan, let newest = WikiPlanLogic.newest(state),
           let doc = WikiPlanLogic.fromVersion(newest).docs.first(where: { $0.slug == target.slug }), let stored = doc.stored {
            let next = WikiPlanLogic.nextVersion(state)
            if let index = target.section, let sections = stored.sections, index < sections.count {
                WikiPlanSectionEditSheet(index: index, stored: sections[index], nextVersion: next) { form in
                    await save(wiki, WikiPlanLogic.sectionEditBody(version: newest.version, slug: stored.slug, section: sections[index], form: form))
                }
            } else {
                WikiPlanEditSheet(number: doc.number, stored: stored, nextVersion: next) { input in
                    await save(wiki, WikiPlanEditRequest(baseVersion: newest.version, docSlug: stored.slug, doc: input))
                }
            }
        }
    }
}
