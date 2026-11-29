import json
import os
import time

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from google import genai
from google.genai import types
from pydantic import BaseModel

load_dotenv()

GEMINI_API_KEY = (
    os.getenv("GEMINI_API_KEY")
    or os.getenv("GOOGLE_API_KEY")
    or ""
).strip()

GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.8-flash").strip()

app = FastAPI(title="MakkalKural API")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Optional comma-separated backup models, tried if the main one stays overloaded
FALLBACK_MODELS = [
    m.strip()
    for m in os.getenv("GEMINI_FALLBACK_MODELS", "").strip().split(",")
    if m.strip()
]

# Debugging information - never print the actual API key
print("========== GEMINI DEBUG ==========")
print("API Key configured:", bool(GEMINI_API_KEY))
print("API Key length:", len(GEMINI_API_KEY))
print("API Key contains newline:", "\n" in GEMINI_API_KEY)
print("API Key contains carriage return:", "\r" in GEMINI_API_KEY)
print(
    "API Key contains control characters:",
    any(ord(c) < 32 for c in GEMINI_API_KEY)
)
print("Model:", repr(GEMINI_MODEL))
print("Model contains newline:", "\n" in GEMINI_MODEL)
print("Fallback models:", repr(FALLBACK_MODELS))
print("==================================")
# Separate client for streaming letters (longer limit, since text arrives gradually)
stream_client = (
    genai.Client(api_key=GEMINI_API_KEY, http_options=types.HttpOptions(timeout=90000))
    if GEMINI_API_KEY
    else None
)

client = (
    genai.Client(api_key=GEMINI_API_KEY, http_options=types.HttpOptions(timeout=25000))  # 25s per call
    if GEMINI_API_KEY
    else None
)

# Predefined department directory (prototype). Model must pick one of these.
DEPARTMENTS = {
    "GCC": "Greater Chennai Corporation - Solid Waste Management / Roads / Streetlights / Storm Water Drains",
    "CMWSSB": "Chennai Metropolitan Water Supply and Sewerage Board (Metro Water)",
    "TANGEDCO": "TANGEDCO / TNPDCL - Tamil Nadu Electricity Board",
    "TNSTC": "Tamil Nadu State Transport Department",
    "HEALTH": "Public Health Department",
    "POLICE": "Greater Chennai Police",
    "OTHER": "Other / Collector's Office (to be routed)",
}

SYSTEM_PROMPT = f"""You are MakkalKural, an assistant that helps citizens of Tamil Nadu, India
file civic grievances. The user's text is dictated speech in Tamil, Tanglish (Tamil written in
English letters mixed with English) or English. Understand the meaning, then return ONLY a JSON object
with exactly these keys:

- "department": short code, one of {list(DEPARTMENTS.keys())}
- "department_name": full official name of the department
- "ward_and_zone": best estimate of the Chennai zone/ward from any landmark mentioned,
  or "Not identifiable - please confirm location" if unsure. Never invent precise numbers with false confidence;
  prefix estimates with "Approx."
- "issue_category": short civic category, e.g. "Sewage / Drainage Overflow", "Garbage / Solid Waste"
- "formal_grievance": a complete formal petition in English with this structure, using line breaks:
  From (Petitioner's name and address placeholders: [Your Name], [Your Address]),
  To (Designation and address of the concerned authority), Date: [Date], Subject,
  "Respected Sir/Madam,", complaint details (formal English, include location and duration),
  Requested action, "Thanking you.", "Yours faithfully,", "[Your Name]"
- "rti_form_a": a draft RTI application under Section 6(1) of the Right to Information Act, 2005,
  to the Public Information Officer of the relevant department, asking 3-4 specific information
  questions about the complaint (action taken, officer responsible, timeline, funds). Mention application
  fee Rs. 10. Use placeholders for personal details.
- "tamil_summary": a simple, polite 2-sentence confirmation in Tamil script saying what was drafted and which department it goes to.

Rules: be faithful to what the citizen said; do not add facts. Output valid JSON only."""


class ComplaintIn(BaseModel):
    text: str
    address: str | None = None  # reverse-geocoded address from the browser (optional)


@app.get("/api/health")
def health():
    return {"ok": True, "ai_configured": client is not None, "model": GEMINI_MODEL}


@app.get("/api/departments")
def departments():
    return DEPARTMENTS


def mock_result(text: str, address: str | None) -> dict:
    """Used only when no API key is configured, so the UI can still be demoed."""
    loc = address or "Velachery, Chennai"
    return {
        "department": "CMWSSB",
        "department_name": DEPARTMENTS["CMWSSB"],
        "ward_and_zone": "Approx. Zone 13 (Adyar)",
        "issue_category": "Sewage / Drainage Overflow",
        "formal_grievance": (
            "From:\n[Your Name]\n[Your Address]\n\n"
            "To:\nThe Area Engineer,\nChennai Metropolitan Water Supply and Sewerage Board,\nChennai\n\n"
            "Date: [Date]\n\n"
            f"Subject: Overflowing drainage at {loc}\n\n"
            "Respected Sir/Madam,\n\n"
            f"I wish to bring to your notice that drainage has been overflowing at {loc} "
            "for the past several days, causing unhygienic conditions and inconvenience to residents.\n\n"
            "I request you to kindly inspect the location and take immediate action to clear the blockage.\n\n"
            "Thanking you.\n\nYours faithfully,\n[Your Name]"
        ),
        "rti_form_a": (
            "To,\nThe Public Information Officer,\nCMWSSB, Chennai\n\n"
            "Subject: Application under Section 6(1) of the Right to Information Act, 2005\n\n"
            "1. Please provide details of complaints received about drainage overflow at the above location.\n"
            "2. Please provide the action taken and the name of the officer responsible.\n"
            "3. Please provide the expected date of resolution.\n\n"
            "Application fee of Rs. 10 is enclosed.\n\n[Your Name]"
        ),
        "tamil_summary": "உங்கள் புகாரை முறையான கடிதமாக தயார் செய்துள்ளேன். இது சென்னை குடிநீர் வாரியத்திற்கு அனுப்பப்படும்.",
        "_demo_mode": True,
    }


def is_temporary(msg: str) -> bool:
    """True for errors that are usually Google-side and worth retrying."""
    m = msg.lower()
    return any(k in m for k in ("503", "504", "500", "429", "unavailable", "resource_exhausted",
                                "deadline", "timed out", "timeout", "overloaded", "internal"))


def call_gemini(user_msg: str, system: str | None = None) -> dict:
    """Call Gemini, retrying on temporary overload (503/429) and trying backup models."""
    last_err = None
    for model in [GEMINI_MODEL] + FALLBACK_MODELS:
        for attempt in range(3):
            try:
                resp = client.models.generate_content(
                    model=model,
                    contents=user_msg,
                    config=types.GenerateContentConfig(
                        system_instruction=system or SYSTEM_PROMPT,
                        response_mime_type="application/json",
                        temperature=0.2,
                    ),
                )
                return json.loads(resp.text)
            except Exception as e:
                last_err = e
                msg = str(e)
                temporary = is_temporary(msg)
                if not temporary:
                    raise
                time.sleep(1.5 * (attempt + 1))
    raise last_err


@app.post("/api/process")
def process(body: ComplaintIn):
    text = body.text.strip()
    if not text:
        raise HTTPException(400, "Complaint text is empty")

    if client is None:
        return mock_result(text, body.address)

    user_msg = f"Citizen's dictated complaint:\n{text}"
    if body.address:
        user_msg += f"\n\nDetected device location (approximate, from GPS): {body.address}"

    try:
        data = call_gemini(user_msg)
    except Exception as e:
    import traceback
    print("========== GEMINI ERROR ==========")
    traceback.print_exc()
    print("==================================")
    raise HTTPException(502, f"AI processing failed: {e}")

    required = ["department", "ward_and_zone", "issue_category", "formal_grievance", "rti_form_a", "tamil_summary"]
    missing = [k for k in required if k not in data]
    if missing:
        raise HTTPException(502, f"AI response missing fields: {missing}")
    data.setdefault("department_name", DEPARTMENTS.get(data["department"], data["department"]))
    return data


# ---------------------------------------------------------------------------
# Fast two-phase flow: /api/analyze (small JSON, ~2s) then /api/draft (streamed text)
# ---------------------------------------------------------------------------

ANALYZE_PROMPT = f"""You are MakkalKural, an assistant for citizens of Tamil Nadu, India.
The user's text is dictated speech in Tamil, Tanglish or English. Understand it and return ONLY a
small JSON object with exactly these keys:
- "department": one of {list(DEPARTMENTS.keys())}
- "department_name": full official name of the department
- "ward_and_zone": best estimate of the Chennai zone/ward from any landmark, prefixed "Approx.",
  or "Not identifiable - please confirm location" if unsure
- "issue_category": short civic category, e.g. "Sewage / Drainage Overflow"
- "tamil_summary": a simple, polite 2-sentence confirmation in Tamil script saying what is being
  drafted and which department it goes to.
Be faithful to what the citizen said. Output valid JSON only."""

DRAFT_PROMPTS = {
    "grievance": """Write a formal petition to the Tamil Nadu government department for the citizen's complaint.
Plain text only (no markdown, no asterisks, no commentary before or after). Use exactly this structure with line breaks:
From:
[Your Name]
[Your Address]
Mobile: [Your Mobile]

To:
(designation and address of the concerned authority)

Date: [Date]

Subject: (one line)

Respected Sir/Madam,

(complaint details in formal English, include location and how long the problem has existed)

Requested action: (what the authority should do)

Thanking you.

Yours faithfully,
[Your Name]

Be faithful to what the citizen said and do not invent facts.""",
    "rti": """Write a draft Right to Information application under Section 6(1) of the RTI Act, 2005 to the
Public Information Officer of the relevant department, about the citizen's complaint.
Plain text only (no markdown, no commentary). Include: To (PIO and department), Date: [Date],
Subject, applicant placeholders [Your Name], [Your Address] and [Your Mobile], 3 or 4 numbered specific questions
(complaints received, action taken, officer responsible, expected resolution date, funds sanctioned),
a line that the application fee of Rs. 10 is enclosed, and a closing with [Your Name].
Do not invent facts.""",
}


class DraftIn(BaseModel):
    text: str
    kind: str  # "grievance" or "rti"
    department_name: str = ""
    issue_category: str = ""
    ward_and_zone: str = ""
    address: str | None = None


@app.post("/api/analyze")
def analyze(body: ComplaintIn):
    text = body.text.strip()
    if not text:
        raise HTTPException(400, "Complaint text is empty")
    if client is None:
        m = mock_result(text, body.address)
        return {k: m[k] for k in ("department", "department_name", "ward_and_zone", "issue_category", "tamil_summary")} | {"_demo_mode": True}

    user_msg = f"Citizen's dictated complaint:\n{text}"
    if body.address:
        user_msg += f"\n\nDetected device location (approximate, from GPS): {body.address}"
    try:
        data = call_gemini(user_msg, ANALYZE_PROMPT)
    except Exception as e:
    import traceback
    print("========== GEMINI ERROR ==========")
    traceback.print_exc()
    print("==================================")
    raise HTTPException(502, f"AI processing failed: {e}")
    for k in ("department", "ward_and_zone", "issue_category", "tamil_summary"):
        if k not in data:
            raise HTTPException(502, f"AI response missing field: {k}")
    data.setdefault("department_name", DEPARTMENTS.get(data["department"], data["department"]))
    return data


def stream_draft(body: DraftIn):
    if stream_client is None:
        m = mock_result(body.text, body.address)
        full = m["formal_grievance"] if body.kind == "grievance" else m["rti_form_a"]
        for i in range(0, len(full), 12):
            yield full[i : i + 12]
            time.sleep(0.03)
        return

    prompt = (
        f"Citizen's dictated complaint:\n{body.text}\n\n"
        f"Department: {body.department_name}\nCategory: {body.issue_category}\n"
        f"Ward/zone estimate: {body.ward_and_zone}\n"
        f"Detected location: {body.address or 'not provided'}\n"
        "(This is the device GPS position. Use it only to identify the complaint location if the citizen did not name one. "
        "Never use it as the applicant's own address.)"
    )
    got_text = False
    last_msg = ""
    for model in [GEMINI_MODEL] + FALLBACK_MODELS:
        for attempt in range(2):
            try:
                stream = stream_client.models.generate_content_stream(
                    model=model,
                    contents=prompt,
                    config=types.GenerateContentConfig(
                        system_instruction=DRAFT_PROMPTS[body.kind],
                        temperature=0.3,
                    ),
                )
                for chunk in stream:
                    if chunk.text:
                        got_text = True
                        yield chunk.text
                return
            except Exception as e:
                last_msg = str(e)
                temporary = is_temporary(last_msg)
                if got_text:
                    yield "\n\n[Connection interrupted. Please click Generate again.]"
                    return
                if not temporary:
                    yield f"[Error: {last_msg}]"
                    return
                time.sleep(1.5 * (attempt + 1))
    yield f"[Error: {last_msg}]"

@app.post("/api/draft")
def draft(body: DraftIn):
    if body.kind not in DRAFT_PROMPTS:
        raise HTTPException(400, "kind must be 'grievance' or 'rti'")
    return StreamingResponse(
        stream_draft(body),
        media_type="text/plain; charset=utf-8",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ---------------------------------------------------------------------------
# Routing rules: tell the AI exactly which department owns which problem
# ---------------------------------------------------------------------------
ROUTING_RULES = """Department routing rules (follow strictly):
- GCC (Greater Chennai Corporation): STREET LIGHTS / street lamps not working (street lights are maintained by GCC, NEVER by the electricity board),
  garbage and solid waste, roads, potholes, footpaths, storm water drains and rainwater stagnation on roads, trees, mosquito control,
  stray animals, public toilets, encroachment, parks.
- CMWSSB (Metro Water): drinking water supply problems, water quality, SEWAGE: sewer blockage, manhole overflow, dirty/sewage water on the road.
  If "drainage overflow" clearly involves sewage, dirty water or a manhole, use CMWSSB; if it is rainwater or a storm drain, use GCC.
- TANGEDCO (electricity board): power cuts, low voltage, transformer faults, fallen or damaged electric poles and wires, electricity meter or bill issues.
  NOT street lights.
- TNSTC: government bus services. HEALTH: public health, hospitals, disease outbreaks. POLICE: crime and law and order.
- OTHER: anything that fits none of the above.
Always choose the department that actually owns the problem, not the one that merely sounds related."""

SYSTEM_PROMPT += "\n\n" + ROUTING_RULES
ANALYZE_PROMPT += "\n\n" + ROUTING_RULES