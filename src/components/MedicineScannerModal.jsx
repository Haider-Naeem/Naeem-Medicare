// src/components/MedicineScannerModal.jsx
import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  X, CheckCircle2, Sparkles, Loader2, FlipHorizontal,
  Zap, AlertCircle, Key, SkipForward, Pause, Play,
} from 'lucide-react';
import { normalizeExpiryDate } from '../utils/batchUtils';

const GEMINI_KEY_STORAGE = 'naeem_medicare_gemini_api_key';

const MODEL_CANDIDATES = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-3-flash-preview',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
];

// Subtle confirmation chime when a side is captured
function playSuccessBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1320, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.19);
  } catch {
    // ignore audio errors
  }
}

// Call Gemini Vision with automatic 404 model fallback
async function callGeminiVision(apiKey, promptText, imageDataUrl) {
  const base64 = imageDataUrl.split(',')[1];
  const parts = [
    { text: promptText },
    { inline_data: { mime_type: 'image/jpeg', data: base64 } },
  ];

  let res = null;
  let lastErrText = '';
  for (const modelName of MODEL_CANDIDATES) {
    res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: 'application/json',
          },
        }),
      }
    );
    if (res.ok) break;
    lastErrText = await res.text();
    if (res.status !== 404) {
      throw new Error(`Gemini error (${res.status}): ${lastErrText.slice(0, 160)}`);
    }
  }

  if (!res || !res.ok) {
    throw new Error(`Gemini error (${res?.status || 404}): ${lastErrText.slice(0, 160)}`);
  }

  const json = await res.json();
  const raw = json?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
  const cleaned = raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
  return JSON.parse(cleaned);
}

const FRONT_PROMPT = `You are a real-time pharmacy medicine box scanner (Pakistan & international medicines).
Look at this live camera frame. Check if the FRONT of a medicine box, bottle, or strip is clearly visible with a readable medicine brand name.
Also check if Batch/Lot number, Expiry Date, Mfg Date, or MRP/Retail Price are printed on this same side — extract them too if visible!
If NOT clearly visible or too blurry, return: {"found": false}
If clearly visible, return ONLY valid JSON:
{
  "found": true,
  "name": "Brand name only (e.g. Azomax, Panadol, Augmentin, Motilium)",
  "strength": "Strength only (e.g. 200mg, 500mg, 625mg, 120ml)",
  "salt": "Generic / active salt composition (e.g. Azithromycin, Paracetamol)",
  "type": "One of: Tablet, Capsule, Syrup, Injection, Drops, Cream, Ointment",
  "unitsPerPack": 1,
  "batchNumber": "Batch or Lot number if visible on this side, else empty string",
  "expiryDate": "YYYY-MM format (e.g. 2027-08) if visible on this side, else empty string",
  "mfgDate": "YYYY-MM format if visible, else empty string",
  "packRetailRate": 0
}`;

const BACK_PROMPT = `You are a real-time pharmacy medicine box scanner.
Look at this live camera frame of the BACK or BOTTOM/FLAP of a medicine box, bottle, or strip.
Check if the Expiry Date, Batch/Lot number, or MRP/Retail Price is clearly readable (including dot-matrix or embossed print).
If NOT clearly readable yet, return: {"found": false}
If clearly readable, return ONLY valid JSON:
{
  "found": true,
  "batchNumber": "Batch or Lot number (or empty string if not shown)",
  "expiryDate": "YYYY-MM format (e.g. 2027-08). Convert AUG 27 or 08/2027 to 2027-08",
  "mfgDate": "YYYY-MM format or empty string",
  "packRetailRate": 0
}`;

export default function MedicineScannerModal({ isOpen, onClose, onApplyScannedData }) {
  const envGeminiKey = (import.meta.env.VITE_GEMINI_API_KEY || '').trim();
  const [geminiKey, setGeminiKey] = useState(
    () => localStorage.getItem(GEMINI_KEY_STORAGE) || envGeminiKey
  );
  const [keyDraft, setKeyDraft] = useState(
    () => localStorage.getItem(GEMINI_KEY_STORAGE) || envGeminiKey
  );
  const [showKeyEdit, setShowKeyEdit] = useState(false);

  // step: 'front' | 'front_ok' | 'back' | 'done'
  const [step, setStep] = useState('front');
  const [frontData, setFrontData] = useState(null);
  const [backData, setBackData] = useState(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [facingMode, setFacingMode] = useState('environment');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

  const [paused, setPaused] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const timerRef = useRef(null);
  const inFlightRef = useRef(false);
  const stepRef = useRef('front');
  const pausedRef = useRef(false);
  const frontDataRef = useRef(null);
  const isOpenRef = useRef(false);

  useEffect(() => {
    stepRef.current = step;
  }, [step]);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    frontDataRef.current = frontData;
  }, [frontData]);

  useEffect(() => {
    isOpenRef.current = isOpen;
  }, [isOpen]);

  const stopCamera = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    inFlightRef.current = false;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
    setTorchOn(false);
    setTorchSupported(false);
    setIsAnalyzing(false);
  }, []);

  const grabFrame = useCallback(() => {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;

    const vw = video.videoWidth;
    const vh = video.videoHeight;
    // Crop to 88%x84% matching the on-screen guide box
    const cropW = Math.round(vw * 0.88);
    const cropH = Math.round(vh * 0.84);
    const cropX = Math.round((vw - cropW) / 2);
    const cropY = Math.round((vh - cropH) / 2);

    // Resize to max 1280px for fast real-time upload while keeping tiny text sharp
    const maxDim = 1280;
    let outW = cropW;
    let outH = cropH;
    if (Math.max(outW, outH) > maxDim) {
      const scale = maxDim / Math.max(outW, outH);
      outW = Math.round(outW * scale);
      outH = Math.round(outH * scale);
    }

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, cropX, cropY, cropW, cropH, 0, 0, outW, outH);
    return canvas.toDataURL('image/jpeg', 0.86);
  }, []);

  const finishAndClose = useCallback(
    (front, back) => {
      stopCamera();
      const validTypes = ['Tablet', 'Capsule', 'Syrup', 'Injection', 'Drops', 'Cream', 'Ointment'];
      const merged = {
        name: front?.name || '',
        strength: front?.strength || '',
        salt: front?.salt || '',
        type: validTypes.includes(front?.type) ? front.type : 'Tablet',
        unitsPerPack: Number(front?.unitsPerPack) || '',
        batchNumber: back?.batchNumber || front?.batchNumber || '',
        expiryDate: normalizeExpiryDate(back?.expiryDate || front?.expiryDate || ''),
        mfgDate: normalizeExpiryDate(back?.mfgDate || front?.mfgDate || ''),
        packRetailRate: Number(back?.packRetailRate) || Number(front?.packRetailRate) || '',
      };
      onApplyScannedData(merged);
      onClose();
    },
    [stopCamera, onApplyScannedData, onClose]
  );

  // Real-time auto-scan loop
  const scheduleNextScan = useCallback(
    (delayMs = 1800) => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(async () => {
        if (!isOpenRef.current || pausedRef.current || inFlightRef.current) return;
        const currentStep = stepRef.current;
        if (currentStep !== 'front' && currentStep !== 'back') return;
        if (!geminiKey.trim()) return;

        const frame = grabFrame();
        if (!frame) {
          scheduleNextScan(600);
          return;
        }

        inFlightRef.current = true;
        setIsAnalyzing(true);
        setErrorMsg('');

        try {
          if (currentStep === 'front') {
            const res = await callGeminiVision(geminiKey.trim(), FRONT_PROMPT, frame);
            if (!isOpenRef.current) return;

            if (res?.found && (res.name || '').trim().length >= 2) {
              playSuccessBeep();
              const frontBatch = (res.batchNumber || '').trim();
              const frontExpiry = normalizeExpiryDate(res.expiryDate || '');
              const frontMfg = normalizeExpiryDate(res.mfgDate || '');
              const frontMrp = Number(res.packRetailRate) || '';

              const parsedFront = {
                name: (res.name || '').trim(),
                strength: (res.strength || '').trim(),
                salt: (res.salt || '').trim(),
                type: res.type || 'Tablet',
                unitsPerPack: Number(res.unitsPerPack) || '',
                batchNumber: frontBatch,
                expiryDate: frontExpiry,
                mfgDate: frontMfg,
                packRetailRate: frontMrp,
              };
              setFrontData(parsedFront);
              frontDataRef.current = parsedFront;
              inFlightRef.current = false;
              setIsAnalyzing(false);

              // If Batch & Expiry were ALREADY printed on the front, finish immediately!
              if (frontExpiry && frontBatch) {
                const autoBack = {
                  batchNumber: frontBatch,
                  expiryDate: frontExpiry,
                  mfgDate: frontMfg,
                  packRetailRate: frontMrp,
                };
                setBackData(autoBack);
                setStep('done');
                stepRef.current = 'done';
                timerRef.current = setTimeout(() => {
                  if (!isOpenRef.current) return;
                  finishAndClose(parsedFront, autoBack);
                }, 950);
                return;
              }

              setStep('front_ok');
              stepRef.current = 'front_ok';

              // Show green tick + "Show Back Image", then auto-switch to back scanning
              timerRef.current = setTimeout(() => {
                if (!isOpenRef.current) return;
                setStep('back');
                stepRef.current = 'back';
                scheduleNextScan(1200);
              }, 1600);
              return;
            }
          } else if (currentStep === 'back') {
            const res = await callGeminiVision(geminiKey.trim(), BACK_PROMPT, frame);
            if (!isOpenRef.current) return;

            const normExp = normalizeExpiryDate(res?.expiryDate || '');
            const batchNo = (res?.batchNumber || '').trim();
            const backMrp = Number(res?.packRetailRate) || '';

            if (res?.found && (normExp || batchNo || backMrp)) {
              playSuccessBeep();
              const parsedBack = {
                batchNumber: batchNo || frontDataRef.current?.batchNumber || '',
                expiryDate: normExp || frontDataRef.current?.expiryDate || '',
                mfgDate: normalizeExpiryDate(res?.mfgDate || '') || frontDataRef.current?.mfgDate || '',
                packRetailRate: backMrp || frontDataRef.current?.packRetailRate || '',
              };
              setBackData(parsedBack);
              setStep('done');
              stepRef.current = 'done';
              inFlightRef.current = false;
              setIsAnalyzing(false);

              // Show green tick briefly, then auto-fill Add Medicine form & close scanner!
              timerRef.current = setTimeout(() => {
                if (!isOpenRef.current) return;
                finishAndClose(frontDataRef.current, parsedBack);
              }, 950);
              return;
            }
          }
        } catch (err) {
          console.error('Real-time scan error:', err);
          setErrorMsg(err.message || 'Scan error occurred.');
          setPaused(true);
          pausedRef.current = true;
          inFlightRef.current = false;
          setIsAnalyzing(false);
          return;
        }

        inFlightRef.current = false;
        setIsAnalyzing(false);
        scheduleNextScan(1800);
      }, delayMs);
    },
    [geminiKey, grabFrame, finishAndClose]
  );

  const startCamera = useCallback(
    async (mode = facingMode) => {
      stopCamera();
      setCameraError('');
      setErrorMsg('');

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError('Live camera is not supported in this browser context.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: mode },
            width: { ideal: 1920, min: 1280 },
            height: { ideal: 1080, min: 720 },
          },
          audio: false,
        });
        streamRef.current = stream;
        setCameraActive(true);

        const track = stream.getVideoTracks()[0];
        if (track && typeof track.getCapabilities === 'function') {
          const caps = track.getCapabilities();
          if (caps.focusMode && caps.focusMode.includes('continuous')) {
            track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
          }
          if (caps.torch) setTorchSupported(true);
        }

        setTimeout(() => {
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
            videoRef.current.play().catch(() => {});
          }
          // Kick off real-time auto-scanning immediately!
          scheduleNextScan(1200);
        }, 120);
      } catch (err) {
        console.error('Camera error:', err);
        setCameraError('Could not access camera. Please allow camera permission and retry.');
      }
    },
    [facingMode, stopCamera, scheduleNextScan]
  );

  // Auto-open live camera whenever modal opens and API key is available
  useEffect(() => {
    if (isOpen) {
      setStep('front');
      stepRef.current = 'front';
      setFrontData(null);
      frontDataRef.current = null;
      setBackData(null);
      setPaused(false);
      pausedRef.current = false;
      setErrorMsg('');
      setShowKeyEdit(false);

      if (geminiKey.trim()) {
        startCamera('environment');
      }
    } else {
      stopCamera();
    }
    return () => stopCamera();
  }, [isOpen, geminiKey, startCamera, stopCamera]);

  if (!isOpen) return null;

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()?.[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next }] });
      setTorchOn(next);
    } catch {
      // ignore
    }
  };

  const handleSaveKey = () => {
    const trimmed = keyDraft.trim();
    if (!trimmed) return;
    localStorage.setItem(GEMINI_KEY_STORAGE, trimmed);
    setGeminiKey(trimmed);
    setShowKeyEdit(false);
  };

  const handleTogglePause = () => {
    const next = !paused;
    setPaused(next);
    pausedRef.current = next;
    if (!next) {
      setErrorMsg('');
      scheduleNextScan(600);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/75 backdrop-blur-xs flex items-center justify-center z-50 p-3 sm:p-4">
      <div className="bg-slate-950 text-white rounded-2xl shadow-2xl w-full max-w-2xl overflow-hidden flex flex-col max-h-[92vh] border border-white/10">
        {/* Top Bar */}
        <div className="bg-gradient-to-r from-purple-700 via-indigo-700 to-purple-800 px-4 py-3 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 bg-white/15 rounded-xl">
              <Sparkles size={18} />
            </div>
            <div>
              <h2 className="font-bold text-base leading-tight">AI Auto Medicine Scanner</h2>
              <p className="text-[11px] text-purple-200">
                Real-time auto-capture • No click needed
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowKeyEdit(!showKeyEdit)}
              className="p-2 bg-white/10 hover:bg-white/20 rounded-lg transition"
              title="Change Gemini API Key"
            >
              <Key size={16} />
            </button>
            <button
              type="button"
              onClick={() => {
                stopCamera();
                onClose();
              }}
              className="p-2 bg-white/10 hover:bg-white/20 rounded-lg transition"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* API Key Setup (only if missing or user clicked Key button) */}
        {(!geminiKey.trim() || showKeyEdit) && (
          <div className="bg-indigo-950/90 border-b border-indigo-500/30 p-4 space-y-2.5 shrink-0">
            <div className="text-xs font-bold text-indigo-200 flex items-center gap-1.5">
              <Key size={14} className="text-indigo-400" />
              {geminiKey.trim() ? 'Update Gemini API Key' : 'Enter Gemini API Key to Start Real-Time AI Scanner'}
            </div>
            <p className="text-[11px] text-indigo-300/90">
              Free key from{' '}
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noreferrer"
                className="underline font-bold text-white"
              >
                aistudio.google.com/apikey
              </a>{' '}
              (saved once in this browser).
            </p>
            <div className="flex gap-2">
              <input
                type="password"
                placeholder="Paste Gemini API key (AIza...)..."
                value={keyDraft}
                onChange={(e) => setKeyDraft(e.target.value)}
                className="flex-1 px-3 py-2 rounded-xl bg-slate-900 border border-indigo-400/50 text-sm text-white outline-none focus:ring-2 focus:ring-indigo-400"
              />
              <button
                type="button"
                onClick={handleSaveKey}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs rounded-xl shrink-0"
              >
                Save & Scan
              </button>
            </div>
          </div>
        )}

        {/* Step Progress Pills */}
        {geminiKey.trim() && (
          <div className="grid grid-cols-2 gap-2 px-4 py-2.5 bg-slate-900 border-b border-white/10 shrink-0 text-xs">
            <div
              className={`px-3 py-2 rounded-xl flex items-center justify-between border ${
                step === 'front'
                  ? 'border-purple-400 bg-purple-500/20 text-white'
                  : 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
              }`}
            >
              <div>
                <div className="font-bold">1. Front Side</div>
                <div className="text-[11px] opacity-80 truncate max-w-[170px]">
                  {frontData ? `${frontData.name} ${frontData.strength}` : 'Name & Salt'}
                </div>
              </div>
              {frontData ? (
                <CheckCircle2 size={20} className="text-emerald-400 shrink-0" />
              ) : (
                <Loader2 size={16} className="animate-spin text-purple-300 shrink-0" />
              )}
            </div>

            <div
              className={`px-3 py-2 rounded-xl flex items-center justify-between border ${
                step === 'done'
                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                  : step === 'back'
                  ? 'border-purple-400 bg-purple-500/20 text-white'
                  : 'border-white/10 bg-white/5 text-slate-400'
              }`}
            >
              <div>
                <div className="font-bold">2. Back / Bottom</div>
                <div className="text-[11px] opacity-80 truncate max-w-[170px]">
                  {backData
                    ? `${backData.batchNumber || ''} ${backData.expiryDate || ''}`.trim()
                    : 'Batch & Expiry'}
                </div>
              </div>
              {step === 'done' ? (
                <CheckCircle2 size={20} className="text-emerald-400 shrink-0" />
              ) : step === 'back' ? (
                <Loader2 size={16} className="animate-spin text-purple-300 shrink-0" />
              ) : (
                <span className="text-[10px] font-semibold opacity-60">Next</span>
              )}
            </div>
          </div>
        )}

        {/* Live Camera Viewfinder */}
        {geminiKey.trim() && (
          <div className="relative flex-1 bg-black flex items-center justify-center min-h-[320px] overflow-hidden">
            {cameraError ? (
              <div className="p-6 text-center space-y-3">
                <AlertCircle size={36} className="text-amber-400 mx-auto" />
                <p className="text-sm text-amber-200">{cameraError}</p>
                <button
                  type="button"
                  onClick={() => startCamera(facingMode)}
                  className="px-5 py-2 bg-purple-600 hover:bg-purple-500 rounded-xl text-sm font-bold"
                >
                  Retry Camera
                </button>
              </div>
            ) : (
              <>
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  autoPlay
                  className="w-full h-full max-h-[58vh] object-contain"
                />

                {/* Scanning Frame Overlay */}
                <div
                  className={`absolute inset-x-[6%] inset-y-[8%] border-2 rounded-2xl pointer-events-none transition-colors duration-300 ${
                    step === 'front_ok' || step === 'done'
                      ? 'border-emerald-400 bg-emerald-500/20 shadow-[0_0_30px_rgba(52,211,153,0.45)]'
                      : isAnalyzing
                      ? 'border-purple-400 shadow-[0_0_20px_rgba(192,132,252,0.35)]'
                      : 'border-white/50 border-dashed'
                  }`}
                />

                {/* Green Tick Overlay on Front Captured / Done */}
                {(step === 'front_ok' || step === 'done') && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-emerald-950/60 backdrop-blur-[2px] animate-in fade-in duration-150 px-4 text-center">
                    <div className="w-20 h-20 rounded-full bg-emerald-500 flex items-center justify-center shadow-2xl mb-3">
                      <CheckCircle2 size={48} className="text-white" />
                    </div>
                    <h3 className="text-xl font-black text-white">
                      {step === 'front_ok' ? 'Front Scanned!' : 'All Details Captured!'}
                    </h3>
                    <p className="text-sm font-semibold text-emerald-200 mt-1">
                      {step === 'front_ok'
                        ? 'Now show BACK / BOTTOM (Batch & Expiry)...'
                        : 'Auto-filling Add Medicine form...'}
                    </p>
                    {step === 'front_ok' && frontData && (
                      <div className="mt-2 px-3 py-1 rounded-full bg-black/50 text-xs text-white font-semibold">
                        {frontData.name} {frontData.strength}
                        {frontData.salt ? ` • ${frontData.salt}` : ''}
                      </div>
                    )}
                  </div>
                )}

                {/* Live Floating Instruction Pill */}
                {(step === 'front' || step === 'back') && (
                  <div className="absolute top-3 left-1/2 -translate-x-1/2 px-4 py-1.5 rounded-full bg-black/75 border border-white/15 text-xs font-bold flex items-center gap-2 whitespace-nowrap shadow-lg">
                    {paused ? (
                      <span className="text-amber-300">Scanner Paused</span>
                    ) : (
                      <>
                        <span
                          className={`w-2 h-2 rounded-full ${
                            isAnalyzing ? 'bg-purple-400 animate-ping' : 'bg-emerald-400 animate-pulse'
                          }`}
                        />
                        <span>
                          {step === 'front'
                            ? 'Hold FRONT of medicine steady...'
                            : 'Now show BACK / BOTTOM (Batch & Expiry)...'}
                        </span>
                      </>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* Error Bar */}
        {errorMsg && (
          <div className="px-4 py-2.5 bg-red-950/90 border-t border-red-500/40 text-xs text-red-200 flex items-center justify-between gap-2 shrink-0">
            <span className="flex items-center gap-1.5">
              <AlertCircle size={15} className="text-red-400 shrink-0" />
              {errorMsg}
            </span>
            <button
              type="button"
              onClick={handleTogglePause}
              className="px-3 py-1 bg-red-600 hover:bg-red-500 text-white rounded-lg font-bold shrink-0"
            >
              Retry
            </button>
          </div>
        )}

        {/* Bottom Controls */}
        {geminiKey.trim() && cameraActive && (
          <div className="px-4 py-3 bg-slate-900 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const next = facingMode === 'environment' ? 'user' : 'environment';
                  setFacingMode(next);
                  startCamera(next);
                }}
                className="px-3 py-2 bg-white/10 hover:bg-white/20 rounded-xl text-xs font-semibold flex items-center gap-1.5"
              >
                <FlipHorizontal size={15} /> Flip
              </button>
              {torchSupported && (
                <button
                  type="button"
                  onClick={toggleTorch}
                  className={`px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 ${
                    torchOn ? 'bg-amber-400 text-slate-950' : 'bg-white/10 hover:bg-white/20'
                  }`}
                >
                  <Zap size={15} /> Flash
                </button>
              )}
              <button
                type="button"
                onClick={handleTogglePause}
                className="px-3 py-2 bg-white/10 hover:bg-white/20 rounded-xl text-xs font-semibold flex items-center gap-1.5"
              >
                {paused ? <Play size={15} /> : <Pause size={15} />}
                {paused ? 'Resume' : 'Pause'}
              </button>
            </div>

            {step === 'back' && frontData && (
              <button
                type="button"
                onClick={() => finishAndClose(frontData, null)}
                className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold flex items-center gap-1.5"
              >
                <SkipForward size={14} /> Skip Back & Fill Form
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
