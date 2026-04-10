"""
═══════════════════════════════════════════════
 SMART VOTING SYSTEM — Eye Recognition Module
 Phase 2: AI-based Eye Detection & Matching
═══════════════════════════════════════════════

Requirements:
  pip install opencv-python numpy requests

Usage:
  1. First, register eye images:
     python eye_recognition.py --register --uid "RFID_UID_HERE"

  2. Then run live verification:
     python eye_recognition.py --verify --uid "RFID_UID_HERE"

How it works:
  - Captures eye region from webcam using Haar cascade
  - Compares with stored eye template using ORB feature matching
  - Sends match result to Node.js server
"""

import cv2
import numpy as np
import os
import sys
import json
import argparse
import requests
import time

# ─── Configuration ───
SERVER_URL = "http://localhost:3000"
DATASET_DIR = os.path.join(os.path.dirname(__file__), "eye_dataset")
CONFIDENCE_THRESHOLD = 0.9  # Minimum match confidence to pass

# Haar cascade for eye detection
EYE_CASCADE_PATH = cv2.data.haarcascades + "haarcascade_eye.xml"
FACE_CASCADE_PATH = cv2.data.haarcascades + "haarcascade_frontalface_default.xml"


def ensure_dataset_dir():
    """Create dataset directory if it doesn't exist."""
    os.makedirs(DATASET_DIR, exist_ok=True)


def get_eye_region(frame):
    """
    Detect face and extract eye region from frame.
    Returns the eye region (grayscale) or None if not found.
    """
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)

    face_cascade = cv2.CascadeClassifier(FACE_CASCADE_PATH)
    eye_cascade = cv2.CascadeClassifier(EYE_CASCADE_PATH)

    faces = face_cascade.detectMultiScale(gray, 1.3, 5)

    if len(faces) == 0:
        return None, None

    # Take the largest face
    (x, y, w, h) = max(faces, key=lambda f: f[2] * f[3])
    face_roi = gray[y:y+h, x:x+w]

    # Detect eyes within face region
    eyes = eye_cascade.detectMultiScale(face_roi, 1.1, 5)

    if len(eyes) < 1:
        return None, (x, y, w, h)

    # Take the first (usually most prominent) eye
    (ex, ey, ew, eh) = eyes[0]
    eye_region = face_roi[ey:ey+eh, ex:ex+ew]

    # Resize to standard size for comparison
    eye_region = cv2.resize(eye_region, (100, 60))

    return eye_region, (x, y, w, h)


def register_eye(uid):
    """
    Capture and save eye images for a voter.
    Captures multiple frames for better matching.
    """
    ensure_dataset_dir()

    cap = cv2.VideoCapture(0)
    if not cap.isOpened():
        print("[ERROR] Cannot open camera")
        return False

    voter_dir = os.path.join(DATASET_DIR, uid)
    os.makedirs(voter_dir, exist_ok=True)

    saved_count = 0
    target_count = 5  # Save 5 eye images for robustness
    frame_count = 0

    print(f"\n{'='*50}")
    print(f"  EYE REGISTRATION for UID: {uid}")
    print(f"  Look at the camera. Need {target_count} eye captures.")
    print(f"  Press 'q' to quit early.")
    print(f"{'='*50}\n")

    while saved_count < target_count:
        ret, frame = cap.read()
        if not ret:
            break

        frame_count += 1
        display = frame.copy()

        eye_region, face_box = get_eye_region(frame)

        # Draw face bounding box
        if face_box is not None:
            (x, y, w, h) = face_box
            cv2.rectangle(display, (x, y), (x+w, y+h), (0, 255, 0), 2)
            cv2.putText(display, "Face Detected", (x, y-10),
                       cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 255, 0), 2)

        if eye_region is not None and frame_count % 10 == 0:
            # Save every 10th frame with detected eye
            img_path = os.path.join(voter_dir, f"eye_{saved_count}.png")
            cv2.imwrite(img_path, eye_region)
            saved_count += 1
            print(f"  [✓] Captured eye image {saved_count}/{target_count}")

        # Show status on screen
        status = f"Captured: {saved_count}/{target_count}"
        cv2.putText(display, status, (10, 30),
                   cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 255, 255), 2)
        cv2.putText(display, "Press 'q' to quit", (10, 60),
                   cv2.FONT_HERSHEY_SIMPLEX, 0.5, (200, 200, 200), 1)

        cv2.imshow("Eye Registration", display)

        if cv2.waitKey(1) & 0xFF == ord('q'):
            break

    cap.release()
    cv2.destroyAllWindows()

    if saved_count > 0:
        print(f"\n[✓] Saved {saved_count} eye images for UID: {uid}")
        print(f"    Location: {voter_dir}")
        return True
    else:
        print("\n[✗] No eye images captured")
        return False


def match_eye(eye_region, uid):
    """
    Match captured eye region against stored templates using ORB features.
    Returns confidence score (0.0 to 1.0).
    """
    voter_dir = os.path.join(DATASET_DIR, uid)

    if not os.path.exists(voter_dir):
        print(f"  [!] No registered eye data for UID: {uid}")
        return 0.0

    # ORB feature detector
    orb = cv2.ORB_create(nfeatures=500)

    # BFMatcher with Hamming distance
    bf = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)

    keypoints1, descriptors1 = orb.detectAndCompute(eye_region, None)

    if descriptors1 is None:
        return 0.0

    best_score = 0.0

    for filename in os.listdir(voter_dir):
        if not filename.endswith(".png"):
            continue

        template = cv2.imread(os.path.join(voter_dir, filename), cv2.IMREAD_GRAYSCALE)
        if template is None:
            continue

        template = cv2.resize(template, (100, 60))
        keypoints2, descriptors2 = orb.detectAndCompute(template, None)

        if descriptors2 is None:
            continue

        matches = bf.match(descriptors1, descriptors2)

        if len(matches) == 0:
            continue

        # Calculate match score
        matches = sorted(matches, key=lambda x: x.distance)
        good_matches = [m for m in matches if m.distance < 50]

        score = len(good_matches) / max(len(matches), 1)
        score = min(score * 1.5, 1.0)  # Scale up but cap at 1.0

        best_score = max(best_score, score)

    return best_score


def verify_eye(uid):
    """
    Live eye verification against stored templates.
    Sends result to the Node.js server.
    """
    voter_dir = os.path.join(DATASET_DIR, uid)

    if not os.path.exists(voter_dir):
        print(f"[ERROR] No eye data registered for UID: {uid}")
        print(f"  Run: python eye_recognition.py --register --uid {uid}")
        return False

    cap = cv2.VideoCapture(0)
    if not cap.isOpened():
        print("[ERROR] Cannot open camera")
        return False

    print(f"\n{'='*50}")
    print(f"  EYE VERIFICATION for UID: {uid}")
    print(f"  Look at the camera for verification.")
    print(f"  Press 'q' to quit.")
    print(f"{'='*50}\n")

    match_scores = []
    verified = False
    frames_needed = 5  # Need 5 good frames for reliable result

    while len(match_scores) < frames_needed:
        ret, frame = cap.read()
        if not ret:
            break

        display = frame.copy()
        eye_region, face_box = get_eye_region(frame)

        # Draw face box
        if face_box is not None:
            (x, y, w, h) = face_box
            cv2.rectangle(display, (x, y), (x+w, y+h), (255, 255, 0), 2)

        if eye_region is not None:
            score = match_eye(eye_region, uid)
            match_scores.append(score)

            color = (0, 255, 0) if score > CONFIDENCE_THRESHOLD else (0, 0, 255)
            cv2.putText(display, f"Confidence: {score:.2f}", (10, 30),
                       cv2.FONT_HERSHEY_SIMPLEX, 0.8, color, 2)
            cv2.putText(display, f"Scans: {len(match_scores)}/{frames_needed}", (10, 60),
                       cv2.FONT_HERSHEY_SIMPLEX, 0.6, (200, 200, 200), 1)

            print(f"  [Scan {len(match_scores)}] Confidence: {score:.2f}")
        else:
            cv2.putText(display, "Looking for eye...", (10, 30),
                       cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 255, 255), 2)

        cv2.imshow("Eye Verification", display)

        if cv2.waitKey(100) & 0xFF == ord('q'):
            break

    cap.release()
    cv2.destroyAllWindows()

    # Calculate average confidence
    if len(match_scores) > 0:
        avg_confidence = sum(match_scores) / len(match_scores)
    else:
        avg_confidence = 0.0

    matched = avg_confidence > CONFIDENCE_THRESHOLD

    print(f"\n{'='*50}")
    print(f"  RESULT: {'✓ MATCH' if matched else '✗ NO MATCH'}")
    print(f"  Average Confidence: {avg_confidence:.2f}")
    print(f"  Threshold: {CONFIDENCE_THRESHOLD}")
    print(f"{'='*50}\n")

    # Send result to server
    try:
        response = requests.post(f"{SERVER_URL}/verify-eye", json={
            "uid": uid,
            "matched": matched,
            "confidence": round(avg_confidence, 3)
        })
        result = response.json()
        print(f"  Server response: {result}")

        if result.get("authComplete"):
            print("\n  ★ FULL AUTHENTICATION COMPLETE — Voter can proceed to vote!")
    except Exception as e:
        print(f"  [!] Could not reach server: {e}")
        print(f"  Make sure server is running at {SERVER_URL}")

    return matched


def main():
    parser = argparse.ArgumentParser(description="Smart Voting System - Eye Recognition")
    parser.add_argument("--register", action="store_true", help="Register eye images for a voter")
    parser.add_argument("--verify", action="store_true", help="Verify eye against stored data")
    parser.add_argument("--uid", type=str, required=True, help="RFID UID of the voter")

    args = parser.parse_args()

    if args.register:
        register_eye(args.uid)
    elif args.verify:
        verify_eye(args.uid)
    else:
        print("Please specify --register or --verify")
        parser.print_help()


if __name__ == "__main__":
    main()
