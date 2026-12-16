# dokja-math

Bounded LaTeX math rendering for chat formulas. The orchestrator's built-in
renderer (`go-latex/mtex`) covers only flat expressions; this service renders
the real subset physics and statistics ask for — subscripts, superscripts,
fractions, accents — with `matplotlib.mathtext`, and answers PNG bytes on
`POST /math/render` (`{expression}` → `{data_b64, content_type}`).

Expressions arrive without `$...$` delimiters; the service wraps them.
Everything is bounded like the built-in renderer: 1024 characters in, one PNG
of at most 256 KiB and 2200×1000 px out, non-math content (URLs, `$ % # &`,
newlines) refused with 422. Renders sit on a white card so black symbols read
on Discord's dark themes.

The orchestrator uses this service when `DOKJA_MATH_ENDPOINT` points at it and
falls back to the built-in renderer when the endpoint is absent or failing;
without the service the stack behaves exactly as before.

## Run

```
pip install -r requirements.txt
python main.py            # --reload for development
```

`GET /status` answers `{"status": "ok"}`; `POST /math/render` takes
`{"expression": "\\rho_\\beta = e^{-\\beta H}"}` and returns the PNG as
base64.

## Test

```
pip install pytest httpx
python -m pytest tests/ -v
```

## Visual study summaries

WhatsApp and Discord chat can answer a request such as “Ningo, faz um resumo visual de
análise combinatória com fórmulas e exemplos” with a study card. The chat
domain recognizes one fenced `study-card` block from the model. With the image,
the message carries only the card title and any text outside the block. When the
card cannot be drawn, the message contains the explanations and formulas.

`POST /math/study-card` accepts a JSON object with `title`, `question`,
two to four `options` (each with `heading`, `body` and optional `latex`),
and `takeaway`. The result is a 1080-pixel-wide PNG of at most 256 KiB.
The orchestrator uses its existing `DOKJA_MATH_ENDPOINT` setting.

A model can select a layout on the opening fence, for example
`study-card sequence`. Comparison adds two column names after the
question and gives a value for each subject on every criterion row. Decision
uses two labeled branches and can split either branch once more by writing
a path such as `Yes > No`. Sequence numbers the stages and connects them in
order. Solution aligns each worked step with its explanation and optional
formula. The original summary format and saved cards remain supported.
The [layout examples](examples/layouts) pair each complete input with its PNG.
