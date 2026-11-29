# MakkalKural (மக்கள் குரல்) - Prototype

Voice-first civic grievance / RTI assistant. Dictate in Tamil, Tanglish or English with
**Wispr Flow** into the big text box, and get a formal petition, RTI Form-A, department routing,
PDF download and a Tamil spoken confirmation.

## Run it

### 1. Backend (Python 3.10+)
```bash
cd backend
python -m venv venv && source venv/bin/activate      # Windows: venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env                                   # then paste your NEW Gemini key into .env
uvicorn main:app --reload --port 8000
```
Check: http://localhost:8000/api/health should show `"ai_configured": true`.
Without a key the backend runs in demo mode with a fixed sample result.

### 2. Frontend (Node 18+)
```bash
cd frontend
npm install
npm run dev
```
Open http://localhost:5173, keep Wispr Flow Desktop running, click the text box and speak.

## How it maps to your steps
1. Voice input: Wispr Flow types into the auto-focused textarea.
2. AI processing: FastAPI `/api/process` calls Gemini (JSON mode) for formal English, category, department.
3. Location: browser geolocation + OpenStreetMap Nominatim reverse geocoding ("Use my location").
4. Department: model must choose from the predefined `DEPARTMENTS` directory in `backend/main.py`.
5. PDF: jsPDF in the browser ("Download PDF").
6. Submission: simulated confirmation only.

## Notes
- Never commit `.env`. Add it to `.gitignore`.
- Tamil voice: "Listen in Tamil" uses browser speech synthesis; it needs a Tamil voice installed (Chrome/Edge on Windows or Android usually have one).
- Ward/zone is an AI estimate, labelled "Approx."
