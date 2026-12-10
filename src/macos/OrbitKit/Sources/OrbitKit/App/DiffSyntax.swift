import Foundation

/// Light syntax colour for the review sheet's diff lines, in the web drawer's file types (`SessionOutputs.tsx`
/// `EXT_LANG`) and token classes (highlight.js `github.css`). Like the web it reads one line at a time, so a
/// construct spanning lines (a block comment's middle) is not carried over; the change's own colour is the row's
/// background, so the text keeps its code colours.
public enum DiffSyntax {
    public enum Token: Equatable, Sendable { case keyword, literal, number, string, comment, function }

    public struct Segment: Equatable, Sendable {
        public let text: String
        /// nil for plain text.
        public let token: Token?
        public init(_ text: String, _ token: Token?) {
            self.text = text
            self.token = token
        }
    }

    public struct Language: Sendable {
        let keywords: Set<String>
        let literals: Set<String>
        let lineComments: [String]
        let blockComment: (open: String, close: String)?
        let quotes: Set<Character>
        /// SQL's keywords match in any case.
        var caseInsensitive = false
        /// A name followed by "(" is coloured as a function.
        var functions = true
    }

    /// The language a path's extension names, or nil for plain text.
    public static func language(forPath path: String) -> Language? {
        guard let dot = path.lastIndex(of: "."), !path[path.index(after: dot)...].contains("/") else { return nil }
        switch path[path.index(after: dot)...].lowercased() {
        case "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs": return script
        case "py": return python
        case "go": return go
        case "rs": return rust
        case "java", "kt", "kts", "cs": return jvm
        case "swift": return swift
        case "rb": return ruby
        case "php": return php
        case "c", "h", "cpp", "cc", "hpp": return cFamily
        case "json", "jsonl", "ndjson": return json
        case "css", "scss", "less": return css
        case "html", "htm", "xml": return markup
        case "yml", "yaml", "toml", "ini", "cfg", "conf", "properties": return config
        case "sh", "bash", "zsh": return shell
        case "sql": return sql
        default: return nil
        }
    }

    /// The line cut into plain and coloured runs that join back to the line.
    public static func segments(_ line: String, _ lang: Language) -> [Segment] {
        let chars = Array(line)
        var out: [Segment] = []
        var plain = ""
        func emit(_ text: String, _ token: Token?) {
            if token == nil { plain += text; return }
            if !plain.isEmpty { out.append(Segment(plain, nil)); plain = "" }
            out.append(Segment(text, token))
        }
        func starts(_ s: String, at i: Int) -> Bool {
            let p = Array(s)
            return i + p.count <= chars.count && Array(chars[i..<(i + p.count)]) == p
        }
        func isWord(_ c: Character) -> Bool { c.isLetter || c.isNumber || c == "_" || c == "$" }
        var i = 0
        while i < chars.count {
            let c = chars[i]
            if let open = lang.lineComments.first(where: { starts($0, at: i) }), !open.isEmpty {
                emit(String(chars[i...]), .comment)
                break
            }
            if let block = lang.blockComment, starts(block.open, at: i) {
                var j = i + block.open.count
                while j < chars.count, !starts(block.close, at: j) { j += 1 }
                j = min(chars.count, j + block.close.count)
                emit(String(chars[i..<j]), .comment)
                i = j
                continue
            }
            if lang.quotes.contains(c) {
                var j = i + 1
                while j < chars.count, chars[j] != c {
                    j += chars[j] == "\\" ? 2 : 1
                }
                if j >= chars.count && c == "'" {
                    // An apostrophe with no partner (a Rust lifetime, prose in a comment-less line) is not a string.
                    emit("'", nil)
                    i += 1
                    continue
                }
                j = min(chars.count, j + 1)
                emit(String(chars[i..<j]), .string)
                i = j
                continue
            }
            if c.isNumber, i == 0 || !isWord(chars[i - 1]) {
                var j = i + 1
                while j < chars.count, chars[j].isHexDigit || chars[j] == "." || chars[j] == "_" || chars[j] == "x"
                    || chars[j] == "X" { j += 1 }
                emit(String(chars[i..<j]), .number)
                i = j
                continue
            }
            if isWord(c) {
                var j = i + 1
                while j < chars.count, isWord(chars[j]) { j += 1 }
                let word = String(chars[i..<j])
                let key = lang.caseInsensitive ? word.lowercased() : word
                if lang.keywords.contains(key) {
                    emit(word, .keyword)
                } else if lang.literals.contains(key) {
                    emit(word, .literal)
                } else if lang.functions, !c.isNumber, chars[j...].first(where: { $0 != " " }) == "(" {
                    emit(word, .function)
                } else {
                    emit(word, nil)
                }
                i = j
                continue
            }
            emit(String(c), nil)
            i += 1
        }
        if !plain.isEmpty { out.append(Segment(plain, nil)) }
        return out
    }

    // MARK: languages

    private static func words(_ s: String) -> Set<String> { Set(s.split(separator: " ").map(String.init)) }

    private static let cLiterals = words("true false null nil undefined NaN Infinity")

    static let script = Language(
        keywords: words("""
        as async await break case catch class const continue debugger default delete do else enum export extends \
        finally for from function get if implements import in instanceof interface let new of private protected \
        public readonly return set static super switch this throw try type typeof var void while with yield \
        declare namespace abstract satisfies keyof infer is
        """),
        literals: cLiterals, lineComments: ["//"], blockComment: ("/*", "*/"), quotes: ["\"", "'", "`"])

    static let python = Language(
        keywords: words("""
        and as assert async await break class continue def del elif else except finally for from global if \
        import in is lambda nonlocal not or pass raise return try while with yield match case self
        """),
        literals: words("True False None"), lineComments: ["#"], blockComment: nil, quotes: ["\"", "'"])

    static let go = Language(
        keywords: words("""
        break case chan const continue default defer else fallthrough for func go goto if import interface map \
        package range return select struct switch type var
        """),
        literals: words("true false nil iota"), lineComments: ["//"], blockComment: ("/*", "*/"),
        quotes: ["\"", "'", "`"])

    static let rust = Language(
        keywords: words("""
        as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move \
        mut pub ref return self Self static struct super trait type unsafe use where while
        """),
        literals: words("true false None Some Ok Err"), lineComments: ["//"], blockComment: ("/*", "*/"),
        // No "'": it opens a lifetime ('a) far more often than a char literal.
        quotes: ["\""])

    static let jvm = Language(
        keywords: words("""
        abstract as break case catch class const continue default do else enum extends final finally for fun if \
        implements import in interface internal is new object override package private protected public return \
        sealed static super switch this throw throws try val var void when while data companion lateinit suspend \
        namespace using readonly struct async await get set
        """),
        literals: cLiterals, lineComments: ["//"], blockComment: ("/*", "*/"), quotes: ["\"", "'"])

    static let swift = Language(
        keywords: words("""
        actor as associatedtype async await break case catch class continue default defer do else enum extension \
        fallthrough fileprivate final for func guard if import in init inout internal is let mutating nonisolated \
        open operator override private protocol public repeat rethrows return self Self some any static struct \
        subscript super switch throw throws try typealias var weak where while
        """),
        literals: cLiterals, lineComments: ["//"], blockComment: ("/*", "*/"), quotes: ["\""])

    static let ruby = Language(
        keywords: words("""
        alias and begin break case class def defined do else elsif end ensure for if in module next not or redo \
        rescue retry return self super then unless until when while yield require attr_reader attr_accessor
        """),
        literals: words("true false nil"), lineComments: ["#"], blockComment: nil, quotes: ["\"", "'"])

    static let php = Language(
        keywords: words("""
        abstract and as break case catch class const continue declare default do echo else elseif extends final \
        finally fn for foreach function global if implements include interface namespace new or private \
        protected public require return static switch throw trait try use var while yield
        """),
        literals: words("true false null TRUE FALSE NULL"), lineComments: ["//", "#"], blockComment: ("/*", "*/"),
        quotes: ["\"", "'"])

    static let cFamily = Language(
        keywords: words("""
        auto break case catch char class const constexpr continue default delete do double else enum explicit \
        extern float for friend goto if inline int long namespace new operator private protected public \
        register return short signed sizeof static struct switch template this throw try typedef typename union \
        unsigned using virtual void volatile while bool
        """),
        literals: words("true false NULL nullptr"), lineComments: ["//"], blockComment: ("/*", "*/"),
        quotes: ["\"", "'"])

    static let json = Language(keywords: [], literals: words("true false null"), lineComments: [],
                               blockComment: nil, quotes: ["\""], functions: false)

    static let css = Language(keywords: words("important"), literals: [], lineComments: [],
                              blockComment: ("/*", "*/"), quotes: ["\"", "'"], functions: false)

    static let markup = Language(keywords: [], literals: [], lineComments: [], blockComment: ("<!--", "-->"),
                                 quotes: ["\""], functions: false)

    static let config = Language(keywords: [], literals: words("true false null yes no on off"),
                                 lineComments: ["#", ";"], blockComment: nil, quotes: ["\"", "'"], functions: false)

    static let shell = Language(
        keywords: words("if then else elif fi for while until do done case esac in function return local export set unset"),
        literals: words("true false"), lineComments: ["#"], blockComment: nil, quotes: ["\"", "'"], functions: false)

    static let sql = Language(
        keywords: words("""
        select from where and or not insert into values update set delete create table alter drop index on join \
        left right inner outer full group by order having limit offset as distinct union all case when then else \
        end is in exists primary key foreign references default constraint unique begin commit rollback with
        """),
        literals: words("true false null"), lineComments: ["--"], blockComment: ("/*", "*/"), quotes: ["'", "\""],
        caseInsensitive: true, functions: false)
}
