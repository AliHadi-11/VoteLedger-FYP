"""Local-only analytics and bilingual help. No model or dataset is downloaded at runtime."""
import json
import math
import os
from pathlib import Path

import numpy as np
from flask import Flask, jsonify, request
from sklearn.cluster import KMeans
from sklearn.ensemble import IsolationForest
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity
from sklearn.preprocessing import StandardScaler
from waitress import serve

ROOT = Path(__file__).resolve().parent
KNOWLEDGE = json.loads((ROOT / 'knowledge.json').read_text(encoding='utf-8'))
QUERIES = [(i, q) for i, item in enumerate(KNOWLEDGE) for q in item['queries']]
VECTORIZER = TfidfVectorizer(analyzer='char_wb', ngram_range=(3, 5), sublinear_tf=True)
HELP_MATRIX = VECTORIZER.fit_transform([q for _, q in QUERIES])
app = Flask(__name__)
app.config['MAX_CONTENT_LENGTH'] = 8 * 1024 * 1024


def classify_help(message, language='en'):
    scores = cosine_similarity(VECTORIZER.transform([message.lower()]), HELP_MATRIX)[0]
    best = int(np.argmax(scores))
    confidence = float(scores[best])
    if confidence < 0.16:
        answer = 'I can help with VoteLedger registration, voting, OTP, results, passkeys, backups and support tickets. Please describe one of these topics, or create a ticket.' if language == 'en' else 'Main VoteLedger registration, voting, OTP, results, passkeys, backup aur tickets mein madad kar sakta hoon. In mein se apna masla batayein ya ticket banayein.'
        return {'answer': answer, 'topic': 'clarify', 'confidence': round(confidence, 3), 'model': 'TF-IDF help retrieval'}
    item = KNOWLEDGE[QUERIES[best][0]]
    return {'answer': item['en' if language == 'en' else 'ur'], 'topic': item['id'], 'confidence': round(confidence, 3), 'model': 'TF-IDF help retrieval'}


def features(events, security_events=None):
    events = sorted(events, key=lambda e: e['timestamp'])
    times = np.array([e['timestamp'] / 1000 for e in events], dtype=float)
    failures = np.array([e['timestamp'] / 1000 for e in (security_events or [])], dtype=float)
    rows = []
    for i, event in enumerate(events):
        t = times[i]
        rows.append([(t % 86400) / 3600, float(event.get('sessionDurationSec', 0)), int(np.sum((times >= t - 60) & (times <= t))), max(0, t - times[i - 1]) if i else 60.0, int(np.sum((failures >= t - 300) & (failures <= t)))])
    return events, np.asarray(rows, dtype=float)


FEATURE_NAMES=['hourUTC','clientSessionSeconds','votesLastMinute','secondsSincePreviousVote','recentAuthenticationFailures']


def cyclic_matrix(matrix):
    values=np.asarray(matrix,dtype=float)
    angle=values[:,0]*2*np.pi/24
    return np.column_stack([np.sin(angle),np.cos(angle),values[:,1:]])


def fit_detectors(matrix):
    scaler=StandardScaler().fit(cyclic_matrix(matrix))
    scaled=scaler.transform(cyclic_matrix(matrix))
    forest=IsolationForest(n_estimators=200,contamination=0.08,random_state=42,n_jobs=1).fit(scaled)
    baseline=scaled[forest.predict(scaled)==1]
    if len(baseline)<3:baseline=scaled
    cluster=KMeans(n_clusters=max(1,min(3,len(np.unique(baseline,axis=0)))),n_init=10,random_state=42).fit(baseline)
    distances=np.min(cluster.transform(baseline),axis=1)
    cutoff=float(np.mean(distances)+2.5*np.std(distances))
    return scaler,forest,cluster,cutoff


def predict_detectors(models,matrix):
    scaler,forest,cluster,cutoff=models
    scaled=scaler.transform(cyclic_matrix(matrix))
    isolated=forest.predict(scaled)==-1
    distant=np.min(cluster.transform(scaled),axis=1)>cutoff
    return isolated & distant,-forest.score_samples(scaled),isolated,distant


def detect_matrix(matrix):
    return predict_detectors(fit_detectors(matrix),matrix)


def explain_row(row):
    signals=[]
    if row[1]<3:signals.append('short client session')
    if row[2]>20:signals.append('high recent ballot volume')
    if row[3]<1:signals.append('small inter-ballot gap')
    if row[4]>5:signals.append('recent authentication failures')
    return ', '.join(signals) or 'unusual feature combination'


@app.before_request
def internal_only():
    import hmac
    data = Path(os.environ.get('VOTELEDGER_DATA', str(ROOT.parent / 'data')))
    try:
        secret = json.loads((data / 'settings.json').read_text())['internal']
    except (OSError, KeyError, ValueError):
        return jsonify(error='service_not_ready'), 503
    if not hmac.compare_digest(request.headers.get('X-VoteLedger-Internal', '').encode(), secret.encode()):
        return jsonify(error='unauthorized'), 401


def json_object():
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else None


def finite_number(value, minimum=0, maximum=8.64e15):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and minimum <= value <= maximum


def valid_events(events, ballots=False):
    if not isinstance(events, list) or len(events) > 20000:
        return False
    for event in events:
        if not isinstance(event, dict) or not finite_number(event.get('timestamp')):
            return False
        if ballots and (not isinstance(event.get('receipt'), str) or not 1 <= len(event['receipt']) <= 128 or not finite_number(event.get('sessionDurationSec', 0), maximum=86400)):
            return False
    return True


@app.get('/health')
def health():
    return jsonify(status='ok', models=['Isolation Forest', 'K-means', 'TF-IDF help retrieval'])


@app.post('/chat')
def chat():
    data = json_object()
    if data is None:
        return jsonify(error='invalid_json'), 400
    message = data.get('message', '')
    if not isinstance(message, str) or not 1 <= len(message.strip()) <= 1500:
        return jsonify(error='invalid_message'), 400
    return jsonify(classify_help(message, data.get('language', 'en')))


@app.post('/analyze')
def analyze():
    data = json_object()
    if data is None:
        return jsonify(error='invalid_json'), 400
    entries = data.get('events', [])
    if not valid_events(entries, ballots=True) or not valid_events(data.get('securityEvents', [])):
        return jsonify(error='invalid_events'), 400
    if len(entries) < 10:
        return jsonify(ready=False, total=len(entries), minimum=10, flags=[])
    try:
        events, matrix = features(entries, data.get('securityEvents', []))
        if not np.isfinite(matrix).all():
            return jsonify(error='invalid_events'), 400
        flags, scores, isolated, distant = detect_matrix(matrix)
    except (TypeError, ValueError, KeyError):
        return jsonify(error='invalid_events'), 400
    samples=[{'receipt':e['receipt'],'score':round(float(scores[i]),4),'flagged':bool(flags[i]),'isolationForestFlag':bool(isolated[i]),'kMeansFlag':bool(distant[i]),'reason':explain_row(matrix[i]),**dict(zip(FEATURE_NAMES,map(float,matrix[i])))} for i,e in enumerate(events)]
    output=[{**sample,'reason':'Isolation Forest + K-means: '+sample['reason']} for sample in samples if sample['flagged']]
    return jsonify(ready=True,total=len(events),flagged=len(output),flags=output,samples=samples,featureNames=FEATURE_NAMES,requiresHumanReview=True,scoreMeaning='Uncalibrated anomaly score; no fraud probability',rule='Both detectors must flag a sample',accuracyTarget=[0.91,0.94],realAccuracy=None)


@app.post('/forecast')
def forecast():
    data = json_object()
    if data is None:
        return jsonify(error='invalid_json'), 400
    try:
        votes, eligible = data['votes'], data['eligible']
        start, end, current = data['startsAt'], data['endsAt'], data['now']
        if not all(finite_number(v) for v in [votes, eligible, start, end, current]) or not isinstance(votes, int) or not isinstance(eligible, int) or votes > eligible or end <= start:
            raise ValueError()
    except (ValueError, TypeError, KeyError):
        return jsonify(error='invalid_forecast_input'), 400
    elapsed = max(60000, current - start)
    remaining = max(0, end - current)
    extra = votes * remaining / elapsed
    projected = min(eligible, round(votes + extra))
    spread = 1.645 * math.sqrt(max(0, extra))
    return jsonify(observed=votes, projected=projected, lower=max(votes, min(eligible, round(votes + extra - spread))), upper=min(eligible, round(votes + extra + spread)), ratePerMinute=round(votes / (elapsed / 60000), 3), model='Observed-rate projection', confidenceNote='Approximate 90% Poisson interval; not a guaranteed outcome', dataSource='recorded anonymous ballots')


if __name__ == '__main__':
    serve(app, host='127.0.0.1', port=int(os.environ.get('AI_PORT', '5001')), threads=4)
