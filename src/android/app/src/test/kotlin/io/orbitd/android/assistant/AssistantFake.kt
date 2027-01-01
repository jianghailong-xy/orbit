package io.orbitd.android.assistant

import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.ApiResponse
import java.util.concurrent.CopyOnWriteArrayList

/** The assistant's routes (apiserver help/help-ask.controller.ts) for the shell tests: one conversation, `q1`, that each press moves. */
internal object AssistantFake {
    /** `helpAsk` of GET /auth/capabilities; null leaves it out, as an older server does. */
    @Volatile var capability: String? = """{"enabled":true}"""
    /** Every write, as `METHOD path body`. */
    val writes = CopyOnWriteArrayList<String>()
    @Volatile var status = "answered"
    @Volatile var draft: String? = null
    @Volatile var messages = ""
    @Volatile var actions = ""
    @Volatile var checks = ""
    @Volatile var feedback = ""
    @Volatile var replies = ""
    @Volatile var page = "null"
    @Volatile var admin: String? = null
    @Volatile var sentTo: String? = null
    @Volatile var past = ""
    /** What the next write is refused with. */
    @Volatile var refuse: Pair<Int, String>? = null

    fun reset() {
        capability = """{"enabled":true}"""; writes.clear(); status = "answered"; draft = null; messages = ""; actions = ""; checks = ""; feedback = ""; replies = ""
        page = "null"; admin = null; sentTo = null; past = ""; refuse = null
    }

    private const val AT = "2026-12-30T10:12:00Z"
    fun question(text: String) = """{"role":"user","text":"$text","at":"$AT"}"""
    fun answer(text: String, card: String? = null) = """{"role":"assistant","text":"$text","at":"$AT"${card?.let { ""","card":$it""" } ?: ""}}"""
    fun said(question: String, answer: String, card: String? = null) { messages = question(question) + "," + answer(answer, card) }

    const val CHANGE = """{"kind":"change-setting","actionId":"a1"}"""
    fun change(state: String = "pending") = """{"id":"a1","kind":"change-setting","state":"$state","title":"Change a setting","reason":"Two sessions are waiting.",
        "setting":{"key":"recaps","title":"Session recaps","from":false,"to":true},"decidedAt":${if (state == "pending") "null" else "\"$AT\""}}"""
    const val OFFER = """{"kind":"check-machine","offer":{"machineId":"r1","machine":"build-box","unavailable":null,"items":[
        {"name":"runner-log","label":"Runner log","note":"The last 200 lines","selected":true},
        {"name":"engine-status","engine":"CLAUDE","label":"Engine status · Claude Code","note":"Version and sign-in","selected":true},
        {"name":"disk-space","label":"Disk space","note":"Free space","selected":false}]}}"""
    fun check(state: String) = """{"id":"c1","machineId":"r1","machine":"build-box","state":"$state","askedAt":"$AT","collectedAt":${if (state == "collecting") "null" else "\"$AT\""},
        "results":${if (state == "collecting") "[]" else """[{"name":"runner-log","label":"Runner log","lines":["connected","session s1 started"]},
            {"name":"engine-status","engine":"CLAUDE","label":"Engine status · Claude Code","facts":{"signedIn":true,"version":"2.1.0"}}]"""}}"""
    const val REPORT_CARD = """{"kind":"send-feedback","feedbackId":"f1","feedback":"bug","title":"Recaps stop","report":"What I did\nOpened a session."}"""
    fun report(sent: Boolean = false, updates: String = "", title: String = "Recaps stop", id: String = "f1", status: String = "new") = """{"id":"$id","state":"${if (sent) "sent" else "offered"}","feedback":"bug","title":"$title",
        "report":"What I did\nOpened a session.","attachmentIds":["i1"],"receivable":true,"sentAt":${if (sent) "\"$AT\"" else "null"},"status":${if (sent) "\"$status\"" else "null"},"updates":[$updates]}"""
    fun update(id: String, note: String?, read: Boolean, status: String? = null, sender: Boolean = false) = """{"id":"$id","note":${note?.let { "\"$it\"" }},"status":${status?.let { "\"$it\"" }},
        "sender":$sender,"by":"Sam","agent":true,"at":"$AT","read":$read}"""
    const val REPLY_CARD = """{"kind":"reply-feedback","replyId":"p1","feedbackId":null,"note":"It works."}"""
    private fun about(id: String, title: String) = """{"askId":"q1","feedbackId":"$id","title":"$title","status":"planned"}"""
    /** A drafted reply; with [choices] it does not say which report it is about. */
    fun reply(sent: Boolean = false, note: String = "It works.", choices: Boolean = false, id: String = "p1", title: String = "Recaps stop") = """{"id":"$id","state":"${if (sent) "sent" else "offered"}","note":"$note",
        "report":${if (choices) "null" else about("f1", title)},"choices":[${if (choices) about("f9", "Pasting an image does nothing") + "," + about("f1", title) else ""}],"sentAt":${if (sent) "\"$AT\"" else "null"}}"""
    fun row(id: String, title: String, outcome: String = "answered") = """{"id":"$id","title":"$title","origin":"Machines","outcome":"$outcome","createdAt":"2026-12-28T10:12:00Z","sentTo":null}"""

    private fun conversation() = """{"id":"q1","title":"First","page":$page,"status":"$status","messages":[$messages],${draft?.let { """"draft":"$it",""" } ?: ""}
        "createdAt":"$AT","checks":[$checks],"actions":[$actions],"feedback":[$feedback],"replies":[$replies]}"""

    private fun ok(body: String) = ApiResponse(200, body.encodeToByteArray())

    fun answer(api: ApiRequest): ApiResponse? {
        val path = api.path.joinToString("/")
        val body = api.body?.takeIf { api.contentType?.startsWith("multipart") != true }?.decodeToString().orEmpty()
        val write = api.method.name != "GET"
        if (path == "auth/capabilities") return ok("""{${capability?.let { """"helpAsk":$it""" } ?: ""}}""")
        if (path != "users/me/preferences" && path != "attachments" && !path.startsWith("attachments/") && !path.startsWith("help/")) return null
        if (write) {
            writes += "${api.method.name} $path $body".trim()
            refuse?.let { (status, message) -> refuse = null; return ApiResponse(status, """{"message":"$message"}""".encodeToByteArray()) }
        }
        return when (path) {
            "users/me/preferences" -> ok("{}")
            "attachments" -> ok("""{"id":"i1"}""")
            "attachments/i1" -> ok("not a picture")
            "help/ask/conversations" -> ok("""{"questions":[$past]}""")
            "help/ask" -> ok("""{"id":"q1"}""")
            "help/ask/q1", "help/ask/q1/messages" -> ok(conversation())
            "help/ask/q1/actions/a1/approve" -> { actions = change("approved"); ok(conversation()) }
            "help/ask/q1/actions/a1/dismiss" -> { actions = change("dismissed"); ok(conversation()) }
            "help/ask/q1/checks" -> { checks = check("collecting"); ok(check("collecting")) }
            "help/ask/q1/checks/c1/send" -> { checks = check("sent"); ok(conversation()) }
            "help/ask/q1/checks/c1/discard" -> { checks = check("discarded"); ok("") }
            "help/ask/q1/feedback/f1" -> { feedback = report(sent = true); ok(conversation()) }
            "help/ask/q1/feedback/f1/replies" -> {
                val note = Regex(""""note":"(.*)"""").find(body)!!.groupValues[1]
                feedback = report(sent = true, update("u1", "Found the cause.", true) + "," + update("r1", note, read = false, sender = true), status = "planned"); ok(conversation())
            }
            "help/ask/q1/replies/p1" -> { replies = reply(sent = true, note = Regex(""""note":"(.*?)"""").find(body)!!.groupValues[1]); ok(conversation()) }
            "help/ask/q1/stuck" -> ok("""{"admin":${admin?.let { """{"name":"$it"}""" } ?: "null"},"sentToAdmin":${sentTo?.let { """{"adminName":"$it","at":"$AT"}""" } ?: "null"}}""")
            "help/ask/q1/admin" -> { sentTo = admin; ok("""{"taskId":"t1","adminName":"$admin","at":"$AT"}""") }
            "help/ask/q1/share" -> ok("""{"link":null,"counts":{"messages":2}}""")
            "help/feedback" -> ok("")
            "help/ask/q1/feedback/f2" -> { feedback = report() + "," + report(sent = true, id = "f2"); ok(conversation()) }
            else -> if (path.endsWith("/read")) ok("") else ApiResponse(404, """{"message":"no such route: $path"}""".encodeToByteArray())
        }
    }
}
