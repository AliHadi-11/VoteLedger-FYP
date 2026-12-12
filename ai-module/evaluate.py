"""Reproducible synthetic evaluation, not evidence of real-election accuracy."""
import csv
import json
import os
import platform
from datetime import datetime, timezone
from pathlib import Path
import sys
# The bundled Windows Python uses an isolated _pth and omits this script's directory.
sys.path.insert(0, str(Path(__file__).resolve().parent))
import numpy as np
from sklearn.metrics import precision_score, recall_score, f1_score, confusion_matrix
from app import classify_help, detect_matrix

rng = np.random.default_rng(42)
# Independent synthetic samples with explicit labels; no real voter data.
normal = np.column_stack([rng.uniform(8, 18, 460), rng.normal(65, 12, 460), rng.poisson(3, 460), rng.uniform(8, 70, 460), rng.poisson(0.2, 460)])
unusual = np.column_stack([rng.uniform(0, 5, 40), rng.uniform(0, 2, 40), rng.integers(30, 90, 40), rng.uniform(0, 0.5, 40), rng.integers(10, 40, 40)])
labels = np.concatenate([np.zeros(460, dtype=int), np.ones(40, dtype=int)])
matrix = np.vstack([normal, unusual])
flags, scores, isolated, distant = detect_matrix(matrix)
tn, fp, fn, tp = confusion_matrix(labels, flags, labels=[0, 1]).ravel()
questions = [
 ('How can I sign up as a voter?', 'register'),
 ('Mera OTP code expire ho gaya', 'otp'),
 ('Can I edit a vote already submitted?', 'duplicate'),
 ('When are election results published?', 'results'),
 ('Does the voting app need internet?', 'offline'),
 ('How do I restore a database backup?', 'backup'),
 ('Admin approval pending hai', 'approval'),
 ('How do I add a Windows Hello passkey?', 'passkey'),
 ('How can I contact the administrator for help?', 'ticket'),
 ('Can the administrator see my secret vote?', 'privacy'),
 ('What is the turnout forecast?', 'forecast'),
 ('How do I change the language to Urdu?', 'language'),
]
answers = [{'question': q, 'expected': topic, 'actual': classify_help(q)['topic']} for q, topic in questions]
report = {
 'dataset': '500 generated timing/activity vectors, seed 42; 460 ordinary and 40 unusual',
 'evaluatedAt': datetime.now(timezone.utc).isoformat(),
 'environment': {'python': platform.python_version(), 'platform': platform.system()},
 'datasetFile': 'synthetic-anomaly-dataset.csv',
 'limitations': 'Synthetic anomaly labels are not confirmed fraud. The unsupervised model fits and scores this same batch, so these metrics are a batch sanity check rather than a held-out generalization estimate. They do not estimate real-election accuracy. Help questions are held out from the bundled query strings, not an independent external benchmark.',
 'anomaly': {'precision': float(precision_score(labels, flags, zero_division=0)), 'recall': float(recall_score(labels, flags, zero_division=0)), 'f1': float(f1_score(labels, flags, zero_division=0)), 'confusionMatrix': [[int(tn), int(fp)], [int(fn), int(tp)]], 'accuracy': float((tp + tn) / len(labels)), 'falsePositiveRate': float(fp / (tn + fp)), 'counts': {'trueNegative': int(tn), 'falsePositive': int(fp), 'falseNegative': int(fn), 'truePositive': int(tp)}},
 'help': {'correct': sum(a['actual'] == a['expected'] for a in answers), 'total': len(answers), 'cases': answers},
}
assert np.isfinite([report['anomaly'][key] for key in ['precision', 'recall', 'f1', 'accuracy', 'falsePositiveRate']]).all()
output_dir = Path(os.environ.get('VOTELEDGER_TEST_EVIDENCE_DIR') or Path(__file__).resolve().parent.parent / 'data' / 'test-evidence')
out = output_dir / 'ai-evaluation.json'
out.parent.mkdir(parents=True, exist_ok=True)
with (out.parent / 'synthetic-anomaly-dataset.csv').open('w', newline='', encoding='utf-8') as stream:
    writer = csv.writer(stream)
    writer.writerow(['hourUTC', 'clientSessionSeconds', 'votesLastMinute', 'secondsSincePreviousVote', 'recentAuthenticationFailures', 'syntheticLabel', 'flagged', 'score', 'isolationForestFlag', 'kMeansFlag'])
    for row, label, flag, score, forest_flag, cluster_flag in zip(matrix, labels, flags, scores, isolated, distant):
        writer.writerow([*map(float, row), int(label), int(flag), float(score), int(forest_flag), int(cluster_flag)])
out.write_text(json.dumps(report, indent=2), encoding='utf-8')
print(json.dumps(report, indent=2))
