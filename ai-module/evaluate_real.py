"""Evaluate reviewed participant metadata with a fixed held-out split."""
import argparse
import csv
import json
from pathlib import Path
import numpy as np
from sklearn.metrics import accuracy_score,precision_score,recall_score,f1_score,confusion_matrix
from sklearn.model_selection import train_test_split
from app import FEATURE_NAMES,fit_detectors,predict_detectors

def evaluate(source):
    with Path(source).open(encoding='utf-8-sig',newline='') as stream:
        rows=list(csv.DictReader(stream))
    rows=[r for r in rows if r.get('reviewLabel') in ('normal','unusual')]
    if len(rows)<50 or len({r['receipt'] for r in rows})!=len(rows):
        raise ValueError('Need at least 50 distinct reviewed receipts; uncertain labels do not count.')
    labels=np.array([int(r['reviewLabel']=='unusual') for r in rows])
    if min(np.bincount(labels,minlength=2))<10:
        raise ValueError('Need at least ten reviewed samples in each class.')
    matrix=np.array([[float(r[k]) for k in FEATURE_NAMES] for r in rows])
    if not np.isfinite(matrix).all() or (matrix<0).any() or (matrix[:,0]>=24).any():
        raise ValueError('Metadata must contain finite nonnegative values and UTC hours below 24.')
    train,test=train_test_split(np.arange(len(rows)),test_size=.25,stratify=labels,random_state=42)
    predictions=predict_detectors(fit_detectors(matrix[train]),matrix[test])
    result={'source':'reviewed participant metadata','samples':len(rows),'trainingSamples':len(train),'testSamples':len(test),'seed':42,'target':[.91,.94],'models':{},'limitations':'Human review labels describe unusual activity, without proving fraud. One random split does not establish field performance.'}
    for name,flags in [('Isolation Forest',predictions[2]),('K-means',predictions[3]),('Combined agreement',predictions[0])]:
        accuracy=float(accuracy_score(labels[test],flags))
        result['models'][name]={'accuracy':accuracy,'precision':float(precision_score(labels[test],flags,zero_division=0)),'recall':float(recall_score(labels[test],flags,zero_division=0)),'f1':float(f1_score(labels[test],flags,zero_division=0)),'confusionMatrix':confusion_matrix(labels[test],flags,labels=[0,1]).tolist(),'withinTarget':.91<=accuracy<=.94}
    return result

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('csv');parser.add_argument('--output',required=True)
    args=parser.parse_args()
    try:
        result=evaluate(args.csv)
    except (KeyError,ValueError,OSError) as error:
        parser.exit(2,str(error)+'\n')
    Path(args.output).write_text(json.dumps(result,indent=2)+'\n')
    print(json.dumps(result,indent=2))
