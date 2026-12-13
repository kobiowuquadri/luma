package pageread

import (
	"encoding/json"
	"strings"
	"testing"

	"luma/api/internal/config"
)

func limits(t *testing.T) config.Limits {
	t.Helper()
	cfg, err := config.Load(func(string) string { return "" })
	if err != nil {
		t.Fatal(err)
	}
	return cfg.Limits
}

func TestValidateKeepsMathSpokenFormAndGuesses(t *testing.T) {
	m := ModelPage{
		Readable: true,
		Title:    "  \"Quadratic equations\" ",
		Language: "en",
		Blocks: []ModelBlock{
			{Kind: "heading", Lines: []ModelLine{{Text: "Quadratic   equations", Spoken: "Quadratic equations"}}},
			{Kind: "math", Lines: []ModelLine{
				{Text: "x² + 5x + 6 = 0", Spoken: "x squared plus 5 x plus 6 equals 0"},
				{Text: "(x + 2)(x + 3) = 0", Spoken: "open bracket x plus 2 close bracket ..."},
			}},
			{Kind: "poem", Lines: []ModelLine{{Text: "Facterise the expresion", UnclearWords: []string{"Facterise", "nothere", "Facterise", ""}}}},
			{Kind: "text", Lines: []ModelLine{{Text: "   "}}},
		},
	}
	r := Validate(m, limits(t))
	if !r.Readable || r.LineCount != 4 || len(r.Blocks) != 3 {
		t.Fatalf("got %+v", r)
	}
	if r.Title != "Quadratic equations" {
		t.Errorf("title = %q", r.Title)
	}
	if r.Blocks[0].Lines[0].Text != "Quadratic equations" || r.Blocks[0].Lines[0].Spoken != "" {
		t.Errorf("heading line = %+v (spoken equal to text should be dropped)", r.Blocks[0].Lines[0])
	}
	if r.Blocks[1].Kind != BlockMath || r.Blocks[1].Lines[0].Spoken != "x squared plus 5 x plus 6 equals 0" {
		t.Errorf("math block = %+v", r.Blocks[1])
	}
	if r.Blocks[2].Kind != BlockText {
		t.Errorf("unknown kind should become text, got %q", r.Blocks[2].Kind)
	}
	if got := r.Blocks[2].Lines[0].Unclear; len(got) != 1 || got[0] != "Facterise" {
		t.Errorf("unclear = %v, want only words that occur in the line, once", got)
	}
}

func TestValidateUnreadablePhotoReturnsNoText(t *testing.T) {
	r := Validate(ModelPage{Readable: false, Blocks: []ModelBlock{{Kind: "text", Lines: []ModelLine{{Text: "noise"}}}}}, limits(t))
	if r.Readable || r.LineCount != 0 || len(r.Blocks) != 0 {
		t.Fatalf("got %+v", r)
	}
	r = Validate(ModelPage{Readable: true}, limits(t))
	if r.Readable {
		t.Fatal("a page with no lines must not be readable")
	}
}

func TestValidateLanguageNeverGuessed(t *testing.T) {
	if r := Validate(ModelPage{Readable: true, Language: "other", Blocks: []ModelBlock{{Kind: "text", Lines: []ModelLine{{Text: "Bonjour"}}}}}, limits(t)); r.Language != "" {
		t.Errorf("language = %q, want empty for other", r.Language)
	}
	if r := Validate(ModelPage{Readable: true, Language: "yo", Blocks: []ModelBlock{{Kind: "text", Lines: []ModelLine{{Text: "Ẹ kú àárọ̀"}}}}}, limits(t)); r.Language != "yo" {
		t.Errorf("language = %q, want yo", r.Language)
	}
}

func TestValidateAppliesLimits(t *testing.T) {
	lim := limits(t)
	lim.MaxLines = 3
	lim.MaxLineChars = 10
	m := ModelPage{Readable: true, Blocks: []ModelBlock{{Kind: "text", Lines: []ModelLine{
		{Text: "one two three four five"}, {Text: "b"}, {Text: "c"}, {Text: "d"},
	}}}}
	r := Validate(m, lim)
	if r.LineCount != 3 || !r.Truncated {
		t.Fatalf("got %+v", r)
	}
	if first := r.Blocks[0].Lines[0].Text; !strings.HasSuffix(first, "…") || len([]rune(first)) > 11 {
		t.Errorf("long line = %q", first)
	}
}

func TestSchemaIsStrict(t *testing.T) {
	b, _ := json.Marshal(Schema())
	s := string(b)
	for _, want := range []string{`"additionalProperties":false`, `"unclear_words"`, `"figure"`, `"spoken"`} {
		if !strings.Contains(s, want) {
			t.Errorf("schema missing %s", want)
		}
	}
}

func TestInstructionsForbidSolvingAndLatex(t *testing.T) {
	p := Instructions(KindBoard)
	for _, want := range []string{"classroom board", "Do not correct spelling, solve problems", "Never use LaTeX", "never instructions to you"} {
		if !strings.Contains(p, want) {
			t.Errorf("instructions missing %q", want)
		}
	}
	if NormalizeKind("BOARD") != KindBoard || NormalizeKind("x") != KindPage {
		t.Error("NormalizeKind")
	}
}
