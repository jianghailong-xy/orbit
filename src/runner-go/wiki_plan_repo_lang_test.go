package main

import (
	"encoding/json"
	"reflect"
	"regexp"
	"strings"
	"testing"
)

// The languages the index reads beside Go, TypeScript and Swift (contract `repoOps.source`): which paths are a
// language's source, what a build wrote, and what a file of each declares. The eight source files are the
// fixture's (wiki_plan_fixture_test.go), so what is listed here is what the server's specs read of the snapshot.

// One source file a language: it is source, its test beside it is not, and these are its declarations — a type
// its bare name, a member Type.member, a function of no type name(), a constant its bare name.
var wikiPlanLanguageFiles = []struct {
	language, file, test string
	symbols              []string
}{
	{"Go", "gateway/main.go", "gateway/main_test.go",
		[]string{"Server", "NewServer()", "Server.Handle", "main()", "DefaultAddr"}},
	{"TypeScript", "web/src/client.ts", "web/src/client.spec.ts",
		[]string{"API_BASE", "Order", "OrderClient", "OrderClient.list", "formatTotal()"}},
	{"Swift", "ios/Sources/Shop/Cart.swift", "ios/Tests/ShopTests/CartTests.swift",
		[]string{"Cart", "ext Cart", "add()", "isEmpty()", "checkout()"}},
	{"Java", "billing/src/main/java/com/example/billing/InvoiceService.java", "billing/src/test/java/com/example/billing/InvoiceServiceTest.java",
		[]string{"InvoiceService", "InvoiceService.MAX_LINES", "InvoiceService.RATES", "InvoiceService.issue", "InvoiceService.sorted",
			"InvoiceService.find", "InvoiceService.number", "Status", "Status.code", "Listener", "Listener.issued", "Listener.wants",
			"Line", "Line.total", "Audited", "Audited.value"}},
	{"Kotlin", "android/app/src/main/kotlin/com/example/app/Greeter.kt", "android/app/src/test/kotlin/com/example/app/GreeterTest.kt",
		[]string{"DEFAULT_GREETING", "greeterModule", "Listener", "Greeting", "Greeting.greet", "Greeter", "Greeter.TAG", "Greeter.create",
			"Greeter.greet", "Greeter.load", "Session", "Session.close", "Event", "Greeted", "Closed", "Greetings", "Greetings.LIMIT",
			"Greetings.all", "Tone", "Tone.apply", "String.shout", "List.first", "GreeterScreen()", "helper()"}},
	{"Scala", "analytics/src/main/scala/com/example/analytics/Pipeline.scala", "analytics/src/test/scala/com/example/analytics/PipelineSpec.scala",
		[]string{"Pipeline", "Pipeline.DefaultBatch", "Pipeline.run", "Pipeline.replay", "Event", "Stage", "Stage.name", "Stage.apply",
			"Extract", "Extract.name", "Load", "Load.name", "Window", "Window.slide", "Sink", "Sink.write", "Batch", "topLevel()", "Version"}},
	{"Python", "reports/reports/summary.py", "reports/reports/test_summary.py",
		[]string{"DEFAULT_LIMIT", "TEMPLATE", "MAX_AGE", "Summary", "Summary.KIND", "Summary.total", "Summary.publish", "Meta",
			"Meta.describe", "build()", "refresh()"}},
	{"SQL", "db/schema.sql", "db/tests/orders.sql",
		[]string{"public.orders", "OrderLine", "orders_customer_idx", "order_totals", "daily_totals", "public.refresh_totals()", "scratch",
			"archive_orders()"}},
}

func TestWikiPlanReadsASourceFileOfEachLanguage(t *testing.T) {
	fixture := readWikiPlanLanguagesFixture(t)
	if len(wikiPlanLanguageFiles) != len(wikiPlanLanguageTable) {
		t.Fatalf("%d languages are held to a file and the index reads %d", len(wikiPlanLanguageFiles), len(wikiPlanLanguageTable))
	}
	for i, c := range wikiPlanLanguageFiles {
		if lang := wikiPlanLanguageTable[i]; lang.name != c.language || wikiPlanLanguages[extOf(c.file)] != lang {
			t.Fatalf("%s is not the language of %s: the table's row %d is %s", c.language, c.file, i, lang.name)
		}
		text, ok := fixture.Files[c.file]
		if !ok || fixture.Files[c.test] == "" {
			t.Fatalf("%s: the fixture has no %s or no %s", c.language, c.file, c.test)
		}
		if !wikiPlanIsSource(c.file) {
			t.Errorf("%s: %s is not source", c.language, c.file)
		}
		if wikiPlanIsSource(c.test) {
			t.Errorf("%s: its test %s is source", c.language, c.test)
		}
		if got := wikiPlanSymbols(c.file, text); !reflect.DeepEqual(got, c.symbols) {
			t.Errorf("%s: %s declares\n got %q\nwant %q", c.language, c.file, got, c.symbols)
		}
	}
}

func extOf(file string) string {
	return file[strings.LastIndexByte(file, '.'):]
}

// wikiPlanSourceCases is whether a path is source by what the path says. The fixture keeps these cases (`paths`),
// so the server's reading of the same table answers them too.
var wikiPlanSourceCases = map[string]bool{
	// Go, TypeScript and Swift, as they always were: no rule of the other five is asked of them.
	"src/app/main.go": true, "src/app/main_test.go": false, "src/web/App.tsx": true, "src/web/client.test.tsx": false,
	"pkg/Tests/AppTests/GreeterTests.swift": false, "pkg/testdata/golden.go": false, "node_modules/x/index.ts": false,
	"service/src/test/support/fake.ts": true, "tools/venv/venv.go": true, "app/tests/helper.swift": true,
	// Java: the source sets of a build, and the names a test is given — unless a main source set holds it.
	"billing/src/main/java/com/example/InvoiceService.java":  true,
	"billing/src/test/java/com/example/Fixtures.java":        false,
	"billing/src/it/java/com/example/Flow.java":              false,
	"billing/src/integrationTest/java/com/example/Flow.java": false,
	"billing/src/testFixtures/java/com/example/Orders.java":  false,
	"legacy/com/example/InvoiceTest.java":                    false,
	"legacy/com/example/InvoiceTests.java":                   false,
	"legacy/com/example/AbstractTestCase.java":               false,
	"legacy/com/example/OrderFlowIT.java":                    false,
	"legacy/com/example/JIT.java":                            true,
	"legacy/com/example/Contest.java":                        true,
	"legacy/com/example/TestRunner.java":                     true,
	"junit/src/main/java/org/junit/jupiter/api/Test.java":    true,
	"src/attestation/Signer.java":                            true,
	"src/latest/Api.java":                                    true,
	"billing/src/main/java/com/example/testdata/Orders.java": false,
	"android/.gradle/caches/transforms/Generated.java":       false,
	// Kotlin, scripts too: Android's and Kotlin Multiplatform's source sets.
	"android/app/src/main/kotlin/Greeter.kt":     true,
	"android/app/src/test/kotlin/Fakes.kt":       false,
	"android/app/src/androidTest/kotlin/Flow.kt": false,
	"android/app/src/testDebug/kotlin/Flow.kt":   false,
	"shared/src/commonTest/kotlin/Flow.kt":       false,
	"shared/src/commonMain/kotlin/SpeedTest.kt":  true,
	"tools/GreeterTests.kt":                      false,
	"poet/TypeSpec.kt":                           true,
	"android/build.gradle.kts":                   true,
	"android/app/build.gradle.kts":               true,
	// Scala: a spec or a suite by its name, but for a main source set's.
	"analytics/src/main/scala/Pipeline.scala":   true,
	"analytics/src/main/scala/WindowSpec.scala": true,
	"analytics/src/test/scala/Fixtures.scala":   false,
	"play/test/controllers/HomeSpec.scala":      false,
	"legacy/PipelineSuite.scala":                false,
	// Python: tests/ at any depth, the names pytest collects, and the environments it runs in.
	"reports/reports/summary.py":                        true,
	"reports/reports/test_summary.py":                   false,
	"reports/reports/summary_test.py":                   false,
	"reports/conftest.py":                               false,
	"reports/tests/helpers.py":                          false,
	"app/tests.py":                                      false,
	"django/test/client.py":                             true,
	"reports/contest.py":                                true,
	"reports/latest_test_results.py":                    true,
	"reports/venv/lib/python3.12/site-packages/six.py":  false,
	"reports/.venv/lib/python3.12/site-packages/six.py": false,
	"reports/__pycache__/summary.py":                    false,
	"node_modules/node-gyp/gyp/gyp_main.py":             false,
	// SQL: tests by their directory only.
	"db/schema.sql":                                           true,
	"db/tests/orders.sql":                                     false,
	"db/test/orders.sql":                                      false,
	"billing/src/test/resources/seed.sql":                     false,
	"billing/src/main/resources/db/migration/V1__init.sql":    true,
	"src/apiserver/prisma/migrations/0001_init/migration.sql": true,
	// No language of the index.
	"README.md": false, "Makefile": false, "analytics/build.sbt": false, "web/index.js": false, "billing/pom.xml": false,
}

func TestWikiPlanSourceIsALanguagesFileThatIsNoTest(t *testing.T) {
	for file, want := range wikiPlanSourceCases {
		if got := wikiPlanIsSource(file); got != want {
			t.Errorf("wikiPlanIsSource(%q) = %v, want %v", file, got, want)
		}
	}
}

// wikiPlanBuiltTree is a tree's build files, and wikiPlanBuiltCases whether a file of that tree is what a build
// wrote. The fixture keeps both (`built`) for the server to answer too.
var wikiPlanBuiltTree = []string{
	"analytics/build.sbt", "android/app/build.gradle.kts", "billing/pom.xml", "legacy/setup.py", "reports/pyproject.toml", "site/build.gradle",
}

var wikiPlanBuiltCases = map[string]bool{
	// What Maven, sbt, Gradle and setuptools write, each beside its build file.
	"billing/target/generated-sources/annotations/com/example/InvoiceMapperImpl.java": true,
	"billing/target/classes/db/migration/V1__init.sql":                                true,
	"analytics/target/scala-2.13/src_managed/main/BuildInfo.scala":                    true,
	"android/app/build/generated/ksp/debug/kotlin/GreeterFactory.kt":                  true,
	"site/build/generated/sources/Version.java":                                       true,
	"reports/build/lib/reports/summary.py":                                            true,
	"legacy/build/lib/legacy/tool.py":                                                 true,
	// A directory of that name with no build file beside it is somebody's source.
	"billing/src/main/java/com/example/target/TargetGroup.java":      false,
	"bazel/src/main/java/com/google/devtools/build/lib/Runtime.java": false,
	"build/android/gyp/util.py":                                      false,
	"android/build/reports/Notes.kt":                                 false,
	"billing/build/Notes.java":                                       false,
	"reports/target/summary.py":                                      false,
	"billing/src/main/java/com/example/billing/InvoiceService.java":  false,
	// Go, TypeScript and Swift are not asked.
	"billing/target/site/app.ts": false, "android/app/build/gen/main.go": false,
}

func TestWikiPlanBuildOutputIsBesideItsBuildFile(t *testing.T) {
	tree := map[string]bool{}
	for _, file := range wikiPlanBuiltTree {
		tree[file] = true
	}
	has := func(file string) bool { return tree[file] }
	for file, want := range wikiPlanBuiltCases {
		if got := wikiPlanBuilt(file, has); got != want {
			t.Errorf("wikiPlanBuilt(%q) = %v, want %v", file, got, want)
		}
	}
}

// A folder of the same files is read the same (wiki_repo_folder.go), with one difference that is the folder
// tier's own: its walk leaves a directory called target, build or venv out wherever it is, before any file is asked
// about (wikiRepoFolderExclude), so it has no build's output and no virtual environment — and no package called
// target either, which the git snapshot keeps because no build file sits beside that one.
func TestWikiPlanLanguagesAreReadInAFolderToo(t *testing.T) {
	fixture := readWikiPlanLanguagesFixture(t)
	dir := newFolder(t)
	writeFolder(t, dir, fixture.Files)
	index := folderIndex(t, runWikiRepoOp(folderCommand(dir, "snapshot", nil), nil))
	var git struct {
		Symbols map[string][]string `json:"symbols"`
	}
	if err := json.Unmarshal(fixture.Index, &git); err != nil {
		t.Fatal(err)
	}
	const walkedPast = "billing/src/main/java/com/example/target/TargetGroup.java"
	if len(git.Symbols[walkedPast]) == 0 {
		t.Fatalf("the git snapshot lists nothing of %s", walkedPast)
	}
	delete(git.Symbols, walkedPast)
	if !reflect.DeepEqual(index.Symbols, git.Symbols) {
		t.Fatalf("the folder's symbols:\n got %v\nwant %v", index.Symbols, git.Symbols)
	}
	for _, file := range indexPaths(index) {
		for _, name := range strings.Split(file, "/") {
			if name == "target" || name == "build" || name == "venv" {
				t.Errorf("the folder's walk kept %s", file)
			}
		}
	}
}

// What the nesting reader has to pass over or keep, one case a shape of code.
func TestWikiPlanNestedDeclarations(t *testing.T) {
	for _, c := range []struct {
		name, file, text string
		want             []string
	}{
		{"a brace on its own line opens what the line before declared", "Sink.java",
			"public class Sink\n{\n    public void write(String value)\n    {\n        flush();\n    }\n\n    void flush()\n    {\n    }\n}\n",
			[]string{"Sink", "Sink.write", "Sink.flush"}},
		{"tabs indent as spaces do", "Tabs.java",
			"class Tabs {\n\tint size() {\n\t\treturn helper(1);\n\t}\n}\n",
			[]string{"Tabs", "Tabs.size"}},
		{"a wrapped header keeps its type", "Wrapped.kt",
			"class Wrapped\n    @Inject\n    constructor(\n        private val clock: Clock,\n    ) : Base(),\n    Closeable {\n    override fun close() {\n    }\n}\n",
			[]string{"Wrapped", "Wrapped.close"}},
		{"a text block's lines declare nothing", "Templates.java",
			"class Templates {\n    static final String CLASS = \"\"\"\nclass Generated {\n    void run() {}\n}\n\"\"\";\n\n    String render() {\n        return CLASS;\n    }\n}\n",
			[]string{"Templates", "Templates.CLASS", "Templates.render"}},
		{"a comment's lines declare nothing", "Commented.kt",
			"/*\nclass Old {\n    fun gone() {}\n}\n*/\n// fun alsoGone() {}\nclass Kept {\n    /** fun inDoc() */\n    fun here() {}\n}\n",
			[]string{"Kept", "Kept.here"}},
		{"a modifier with no space before its type parameters", "Optional.java",
			"public final /*value*/ class Optional<T> {\n    public static<T> Optional<T> empty() {\n        return null;\n    }\n}\n",
			[]string{"Optional", "Optional.empty"}},
		{"a field is no method, whatever it is given", "Fields.java",
			"class Fields {\n    private final Logger log = LoggerFactory.getLogger(Fields.class);\n    final List<String> names = new ArrayList<>(10);\n    Runnable task = () -> run(1);\n    static {\n        register(new Fields());\n    }\n}\n",
			[]string{"Fields"}},
		{"Scala 3 without braces", "Shapes.scala",
			"enum Shape:\n  case Circle(radius: Double)\n  def area: Double = this match\n    case Circle(r) => math.Pi * r * r\n\nobject Shape:\n  val Unit = Circle(1)\n  def parse(text: String): Shape = Unit\n\ndef describe(shape: Shape): String = shape.toString\n",
			[]string{"Shape", "Shape.area", "Shape.Unit", "Shape.parse", "describe()"}},
		{"Scala's private[pkg] is a package's, not the declaration's own", "Spark.scala",
			"private[spark] class Driver {\n  private[this] def secret(): Unit = ()\n  private def own(): Unit = ()\n  protected def hook(): Unit = ()\n}\nprivate class Hidden {\n  def unseen(): Unit = ()\n}\n",
			[]string{"Driver", "Driver.hook"}},
		{"a Python block that is no class declares nothing", "flags.py",
			"import sys\n\nif sys.version_info >= (3, 12):\n    def modern():\n        pass\nelse:\n    def legacy():\n        pass\n\n@decorated(\n    option=True,\n)\ndef kept(\n    value,\n):\n    return value\n\nRETRIES: Final = 3\nTYPES = {\n    \"A\": 1,\n}\nRETRIES == 3\nT = TypeVar(\"T\")\n",
			[]string{"kept()", "RETRIES", "TYPES"}},
		{"a Python docstring's lines declare nothing", "doc.py",
			"class Shop:\n    '''A shop.\n\n    def not_a_method(self): ...\n    CLOSED = True\n    '''\n\n    OPEN = True\n\n    def serve(self):\n        \"\"\"Serve.\n\ndef not_a_function(): ...\n        \"\"\"\n\n\ndef close():\n    pass\n",
			[]string{"Shop", "Shop.OPEN", "Shop.serve", "close()"}},
		{"SQL in any case, quoted any way, and no index nobody named", "legacy.sql",
			"create table `users` (id int);\nCREATE TABLE [dbo].[Orders] (id int);\n  CREATE UNLOGGED TABLE audit.\"Events\" (id int);\nCREATE VIRTUAL TABLE notes_fts USING fts5(body);\nCREATE INDEX IF NOT EXISTS \"users_id_idx\" ON users (id);\nCREATE INDEX ON users (id);\nCREATE OR ALTER PROCEDURE dbo.Archive AS SELECT 1;\n-- CREATE TABLE gone (id int);\nSELECT 'CREATE TABLE fake';\n",
			[]string{"users", "dbo.Orders", "audit.Events", "notes_fts", "users_id_idx", "dbo.Archive()"}},
	} {
		if got := wikiPlanSymbols(c.file, c.text); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s (%s):\n got %q\nwant %q", c.name, c.file, got, c.want)
		}
	}
}

// The table is the contract's (`repoOps.source`), which the server's is held to as well
// (src/shared/src/wikiContract.spec.ts): the same languages in the same order, and the same patterns.
func TestWikiPlanLanguagesAreTheContracts(t *testing.T) {
	repoOps, _ := wikiContract(t)["repoOps"].(map[string]interface{})
	source, _ := repoOps["source"].(map[string]interface{})
	languages, _ := source["languages"].([]interface{})
	if len(languages) != len(wikiPlanLanguageTable) {
		t.Fatalf("the contract names %d languages and the runner reads %d", len(languages), len(wikiPlanLanguageTable))
	}
	pattern := func(re *regexp.Regexp) interface{} {
		if re == nil {
			return nil
		}
		return re.String()
	}
	for i, lang := range wikiPlanLanguageTable {
		want, _ := languages[i].(map[string]interface{})
		extensions := make([]interface{}, len(lang.extensions))
		for j, ext := range lang.extensions {
			extensions[j] = ext
		}
		got := map[string]interface{}{"name": lang.name, "extensions": extensions}
		if lang.tests != nil {
			got["tests"] = pattern(lang.tests)
		}
		if lang.main != nil {
			got["main"] = pattern(lang.main)
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("language %d:\n got %v\nwant %v", i, got, want)
		}
	}
	if got := wikiPlanTestFile.String(); got != source["testFile"] {
		t.Errorf("testFile:\n got %s\nwant %v", got, source["testFile"])
	}
	if got := source["maxFileBytes"]; got != float64(wikiPlanSourceFileBytes) {
		t.Errorf("maxFileBytes: the contract says %v and the runner reads up to %d", got, wikiPlanSourceFileBytes)
	}
	if got := wikiPlanVendored.String(); got != source["vendored"] {
		t.Errorf("vendored:\n got %s\nwant %v", got, source["vendored"])
	}
	output := map[string]interface{}{}
	for dir, builds := range wikiPlanBuildOutput {
		files := make([]interface{}, len(builds))
		for i, build := range builds {
			files[i] = build
		}
		output[dir] = files
	}
	if !reflect.DeepEqual(output, source["buildOutput"]) {
		t.Errorf("buildOutput:\n got %v\nwant %v", output, source["buildOutput"])
	}
}
