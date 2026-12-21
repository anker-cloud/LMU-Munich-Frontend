import { useState, useEffect, useMemo, useRef } from 'react';
import { Brain, ArrowRight, Loader2, CheckCircle2, Clock, ClipboardList, UploadCloud, ArrowLeft } from 'lucide-react';
import { Card, CardContent } from '../components/ui/card';
import { Button } from '../components/ui/button';
import { Progress } from "../components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import { ScanList } from '../components/ScanList';
import { api } from '../api';
import { FLAIR_NOTICE, SCAN_LABELS, useScanFiles, type Scans, type ScanType } from '../scans';
import type { BackendResponse } from '../types';

// Steps the backend reports at GET /progress/{job_id}, with the part of the
// bar each one fills and the text shown. Skull-stripping takes most of a raw
// scan's run (~50 s of ~80 s); an already stripped scan skips it.
const STEPS: Record<string, { from: number; to: number; text: string }> = {
  queued:      { from: 5,  to: 8,  text: 'Waiting for the analysis before this one to finish…' },
  preprocess:  { from: 8,  to: 20, text: 'Preparing the scan…' },
  skull_strip: { from: 20, to: 60, text: 'Removing the skull (HD-BET)…' },
  predict:     { from: 60, to: 66, text: 'Predicting the diagnosis…' },
  shap:        { from: 66, to: 82, text: 'Explaining the clinical values (SHAP)…' },
  gradcam:     { from: 82, to: 94, text: 'Computing the heatmap (Grad-CAM)…' },
  saving:      { from: 94, to: 98, text: 'Saving the result…' },
  done:        { from: 98, to: 99, text: 'Finishing…' },
};

// ID for following one run at GET /progress/{job_id}. Not crypto.randomUUID():
// that only exists on HTTPS pages, and the dashboard is served over HTTP.
const newJobId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

interface ProcessingPageProps {
  onComplete: (data: BackendResponse | null) => void;
  onBack?: () => void;
  patientId: string;
  scans?: Scans;
  isAddingScan?: boolean;
}

export function ProcessingPage({ onComplete, onBack, patientId, scans: initialScans, isAddingScan }: ProcessingPageProps) {
  // If adding scan to existing patient with scan(s), start analyzing immediately
  const [step, setStep] = useState<'form' | 'upload' | 'analyzing'>(
    isAddingScan && initialScans ? 'analyzing' : (patientId === 'NEW' ? 'form' : 'upload')
  );
  const [progress, setProgress] = useState(0);
  const [analysisResult, setAnalysisResult] = useState<BackendResponse | null>(null);
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const { items, addFiles, setType, remove, scans, error: fileError } = useScanFiles(initialScans);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Current run's job ID and the step the backend last reported (null until
  // it reports one, or if it doesn't support progress)
  const jobIdRef = useRef('');
  const runStartRef = useRef(0);
  const [serverStep, setServerStep] = useState<string | null>(null);

  const [formData, setFormData] = useState({
    SEX: "",
    AGE: "",
    EDUCATION: "",
    CDR: "",
    MMSE: "",
    APGEN1: "",
    APGEN2: ""
  });

  const fieldErrors = useMemo(() => {
    const errs: Record<string, string> = {};
    const age = Number(formData.AGE);
    const edu = Number(formData.EDUCATION);
    const mmse = Number(formData.MMSE);

    if (formData.AGE && (age <= 0 || age > 120)) errs.AGE = "Range: 1-120";
    if (formData.EDUCATION && (edu < 0 || edu > 100)) errs.EDUCATION = "Range: 0-100";
    if (formData.EDUCATION && formData.AGE && !errs.EDUCATION && !errs.AGE && edu >= age) {
      errs.EDUCATION = "Must be less than age";
    }
    if (formData.MMSE && (mmse < 0 || mmse > 30)) errs.MMSE = "Range: 0-30";

    return errs;
  }, [formData]);

  // All 7 fields are optional — a field only blocks submission if it's
  // filled in with a value that violates its own range constraint.
  const isFormValid = Object.keys(fieldErrors).length === 0;

  // T1w + FLAIR + clinical values would need LMU's combined model (all_mod),
  // which can't be loaded with the files delivered so far. Stop it here with
  // an explanation instead of letting the analysis fail. For an existing
  // patient the clinical values are stored in the backend, so two scans at
  // once are not offered there.
  const bothScans = !!(scans?.t1w && scans?.flair);
  const combinedModelError = !bothScans ? ''
    : patientId !== 'NEW'
      ? 'T1w and FLAIR together are not available for existing patients yet. Please remove one scan.'
      : Object.values(formData).some(v => v !== '')
        ? 'T1w and FLAIR together with clinical values is not available yet. Please go back and upload one scan, or leave all clinical values empty.'
        : '';

  const getButtonDisabledReason = () => {
    if (isLoading) return 'Processing...';
    if (Object.keys(fieldErrors).length > 0) return 'Fix validation errors';
    if (combinedModelError) return 'This combination is not available yet';
    return '';
  };


  const handleStartAnalysis = async () => {
    if (!scans || combinedModelError) return;

    if (patientId === 'NEW' && !isFormValid) return;

    setError('');
    setIsLoading(true);
    setStep('analyzing');
    setProgress(0);
    setServerStep(null);
    jobIdRef.current = newJobId();
    runStartRef.current = Date.now();

    try {
      let result;
      if (patientId === 'NEW') {
        // Use register-and-predict endpoint for new patients
        console.log('Sending data:', formData);
        result = await api.registerAndPredict(formData, scans, jobIdRef.current);

        // Ensure patient_info is included in result for dashboard display
        // Backend should return this, but we'll merge as fallback.
        // Blank fields stay empty (shown as N/A), never 0 or "Female".
        if (result && !result.patient_info) {
          const num = (v: string) => (v === '' || v == null ? null : Number(v));
          result.patient_info = {
            age: num(formData.AGE),
            sex: formData.SEX === "1" ? "Male" : formData.SEX === "2" ? "Female" : null,
            education: num(formData.EDUCATION),
            cdr: num(formData.CDR),
            mmse: num(formData.MMSE),
            apgen1: num(formData.APGEN1),
            apgen2: num(formData.APGEN2),
          };
        }
      } else {
        // Use predict endpoint for existing patients — backend fetches stored tabular data
        console.log('Existing patient predict - patientId:', patientId);
        result = await api.predictExistingPatient(patientId, scans, jobIdRef.current);
      }
      setAnalysisResult(result);
    } catch (e: any) {
      console.error('Analysis error:', e);
      console.error('Error response:', e?.response?.data);
      console.error('Error status:', e?.response?.status);
      const errorMsg = e?.response?.data?.detail || e?.message || 'Analysis operation rejected by remote API context.';
      setError(typeof errorMsg === 'string' ? errorMsg : JSON.stringify(errorMsg));
      setStep(patientId === 'NEW' ? 'form' : 'upload');
    } finally {
      setIsLoading(false);
    }
  };

  // Ask the backend which step the run is at, every 1.5 s while it runs
  useEffect(() => {
    if (step !== 'analyzing' || error || analysisResult) return;
    let stopped = false;
    const poll = async () => {
      if (!jobIdRef.current) return;
      const p = await api.getProgress(jobIdRef.current);
      if (!stopped && p && STEPS[p.step]) setServerStep(p.step);
    };
    poll();
    const timer = setInterval(poll, 1500);
    return () => { stopped = true; clearInterval(timer); };
  }, [step, error, analysisResult]);

  // Progress bar effect. With a step from the backend, the bar moves within
  // that step's part of the bar (slowing down towards its end, never going
  // back). Without one, it stays in the "Scan" part for the first 15 s (upload
  // and checks); after that (a backend without progress) it eases towards 90%
  // over the usual run time and waits for the response.
  useEffect(() => {
    if (step === 'analyzing' && !error && !analysisResult) {
      const range = serverStep ? STEPS[serverStep] : null;
      const timer = setInterval(() => {
        setProgress((prev) => {
          if (!range) {
            const target = Date.now() - runStartRef.current < 15000 ? 8 : 90;
            return prev >= target ? prev : prev + Math.max(0.05, (target - prev) * 0.03);
          }
          const p = Math.max(prev, range.from);
          return p >= range.to ? p : p + Math.max(0.05, (range.to - p) * 0.05);
        });
      }, 500);
      return () => clearInterval(timer);
    }
    // Stop progress and reset when error occurs
    if (error) {
      setProgress(0);
    }
    // Set progress to 100 when result is received
    if (analysisResult) {
      setProgress(100);
    }
  }, [step, error, analysisResult, serverStep]);

  // Auto-start analysis when adding scan to existing patient
  useEffect(() => {
    if (isAddingScan && initialScans && step === 'analyzing' && !isLoading && !analysisResult) {
      const runAnalysis = async () => {
        setError('');
        setIsLoading(true);
        setServerStep(null);
        jobIdRef.current = newJobId();
        runStartRef.current = Date.now();

        try {
          const result = await api.predictExistingPatient(patientId, initialScans, jobIdRef.current);
          setAnalysisResult(result);
        } catch (e) {
          const error = e as Error;
          setError(error.message || 'Analysis operation rejected by remote API context.');
          setStep('upload');
        } finally {
          setIsLoading(false);
        }
      };

      runAnalysis();
    }
  }, [isAddingScan, initialScans, step, patientId, isLoading, analysisResult]);

  if (step === 'upload') {
    return (
      <div className="h-screen bg-[#f8fafc] flex flex-col items-center justify-center p-4">
        <Card className="max-w-2xl w-full border-none shadow-xl bg-white ring-1 ring-slate-100 relative">
          {onBack && (
            <button
              onClick={onBack}
              className="absolute top-6 right-6 h-10 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-lg shadow-md flex items-center gap-2 transition-all cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              Back
            </button>
          )}
          <CardContent className="p-10">
            <div className="flex items-center gap-4 mb-8 border-b pb-6">
              <div className="p-3 bg-blue-600 rounded-xl shadow-lg shadow-blue-100"><Brain className="w-6 h-6 text-white" /></div>
              <div>
                <h2 className="text-2xl font-black text-slate-900">Upload MRI Scan</h2>
                <p className="text-sm text-slate-500">Patient ID: <span className="font-bold text-slate-700">{patientId}</span></p>
              </div>
            </div>

            <div
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => { e.preventDefault(); setIsDragging(false); addFiles(e.dataTransfer.files); }}
              className={`w-full py-16 border-2 border-dashed rounded-3xl cursor-pointer transition-all flex flex-col items-center justify-center text-center ${
                isDragging ? "border-blue-500 bg-blue-50" : "border-slate-200 bg-slate-50/50 hover:bg-slate-100"
              }`}
            >
              <UploadCloud className="w-12 h-12 mb-3 text-slate-400 mx-auto" />
              <p className="text-base font-bold text-slate-700">Click or drag to upload</p>
              <p className="text-xs text-slate-400 uppercase tracking-widest mt-1">T1w or FLAIR · NIfTI or ZIP</p>
              <input
                type="file"
                ref={fileInputRef}
                className="hidden"
                onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }}
                accept=".nii,.gz,.zip"
              />
            </div>
            <div className="mt-4"><ScanList items={items} onTypeChange={setType} onRemove={remove} /></div>
            {scans?.flair && FLAIR_NOTICE && <div className="text-amber-900 bg-amber-50 p-3 rounded-xl text-xs font-bold mt-4 border border-amber-300">{FLAIR_NOTICE}</div>}
            {(fileError || combinedModelError) && <div className="text-red-600 text-xs font-bold mt-4 text-center">{fileError || combinedModelError}</div>}
            {error && <div className="text-red-500 bg-red-50 p-3 rounded-xl text-xs font-mono font-bold mt-4 border border-red-100">{error}</div>}

            <Button
              onClick={handleStartAnalysis}
              disabled={!scans || !!combinedModelError}
              className={`w-full mt-8 h-14 font-bold rounded-xl shadow-lg flex items-center justify-center gap-2 transition-all ${
                !scans || combinedModelError
                ? 'bg-slate-200 text-slate-400 cursor-not-allowed shadow-none'
                : 'bg-blue-600 hover:bg-blue-700 text-white scale-100 active:scale-95'
              }`}
            >
              {isLoading ? '⏳ Analyzing…' : '→ Start Analysis'}
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  // =========================================================================
  // VIEW SCREEN 2: CLINICAL INPUT MATRIX FORM (NEW REGISTRATION PATH)
  // =========================================================================
  if (step === 'form') {
    return (
      <div className="min-h-screen bg-[#f8fafc] flex flex-col items-center justify-center p-6 md:p-12 animate-in fade-in duration-300">
        <Card className="max-w-2xl w-full border-none shadow-2xl bg-white ring-1 ring-slate-100 my-auto relative">
          {onBack && (
            <button
              onClick={onBack}
              className="absolute top-6 right-6 h-9 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-lg shadow-sm flex items-center gap-2 transition-all cursor-pointer border border-slate-200"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back
            </button>
          )}
          <CardContent className="p-8 md:p-10">
            <div className="flex items-center gap-4 mb-8 border-b pb-6 border-slate-100">
              <div className="p-3 bg-blue-600 rounded-xl shadow-lg shadow-blue-100">
                <ClipboardList className="w-6 h-6 text-white" />
              </div>
              <div>
                <h2 className="text-2xl font-black text-slate-900 tracking-tight">Clinical Metadata</h2>
                <p className="text-sm text-slate-500 font-medium">Verify system parameters prior to neural model classification.</p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5">
              {/* Scans being analysed, with the type the user confirmed */}
              <div className="sm:col-span-2 flex flex-wrap gap-2">
                {scans && (Object.keys(scans) as ScanType[]).map(type => (
                  <span key={type} title={scans[type]?.name} className="max-w-full truncate rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700">
                    <span className="text-blue-600">{SCAN_LABELS[type]}</span> · {scans[type]?.name}
                  </span>
                ))}
              </div>
              {/* INFO BANNER - Patient ID auto-generated */}
              <div className="sm:col-span-2 mb-2">
                <div className="bg-blue-50 border border-blue-200 p-4 rounded-xl">
                  <div className="flex items-start gap-3">
                    <div className="p-1.5 bg-blue-100 rounded-lg text-blue-700">
                      <Brain className="w-4 h-4" />
                    </div>
                    <div className="flex-1">
                      <h3 className="text-xs font-black text-blue-900 uppercase tracking-wider mb-0.5">Patient ID Auto-Assignment</h3>
                      <p className="text-xs text-blue-700 font-medium leading-relaxed">
                        A unique patient identifier will be automatically generated by the system after analysis completion. You will see the assigned ID on the results dashboard.
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-0.5">Sex Parameters (1:M, 2:F)</label>
                <Select onValueChange={(v: string) => setFormData({...formData, SEX: v})} value={formData.SEX}>
                  <SelectTrigger className="h-12 bg-slate-50 border-slate-200 rounded-xl font-bold text-slate-700"><SelectValue placeholder="Select sex" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1">1 - Male</SelectItem>
                    <SelectItem value="2">2 - Female</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between items-center px-0.5">
                  <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Age (in Years)</label>
                  {fieldErrors.AGE && <span className="text-[10px] text-red-500 font-bold">* {fieldErrors.AGE}</span>}
                </div>
                <input 
                  type="number" 
                  className={`w-full h-12 bg-slate-50 border rounded-xl px-4 text-sm font-bold outline-none focus:bg-white focus:ring-4 transition-all ${fieldErrors.AGE ? 'border-red-300 focus:border-red-500 focus:ring-red-500/10' : 'border-slate-200 focus:border-blue-500 focus:ring-blue-500/10'}`} 
                  placeholder="e.g. 72" 
                  value={formData.AGE} 
                  onChange={(e) => setFormData({...formData, AGE: e.target.value})} 
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-0.5">CDR</label>
                <Select onValueChange={(v: string) => setFormData({...formData, CDR: v})} value={formData.CDR}>
                  <SelectTrigger className="h-12 bg-slate-50 border-slate-200 rounded-xl font-bold text-slate-700"><SelectValue placeholder="Select CDR" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="0">0.0</SelectItem>
                    <SelectItem value="0.5">0.5</SelectItem>
                    <SelectItem value="1">1.0</SelectItem>
                    <SelectItem value="2">2.0</SelectItem>
                    <SelectItem value="3">3.0</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between items-center px-0.5">
                  <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest">MMSE (0-30)</label>
                  {fieldErrors.MMSE && <span className="text-[10px] text-red-500 font-bold">* {fieldErrors.MMSE}</span>}
                </div>
                <input 
                  type="number" 
                  className={`w-full h-12 bg-slate-50 border rounded-xl px-4 text-sm font-bold outline-none focus:bg-white focus:ring-4 transition-all ${fieldErrors.MMSE ? 'border-red-300 focus:border-red-500 focus:ring-red-500/10' : 'border-slate-200 focus:border-blue-500 focus:ring-blue-500/10'}`} 
                  placeholder="Evaluation Score Value" 
                  value={formData.MMSE} 
                  onChange={(e) => setFormData({...formData, MMSE: e.target.value})} 
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between items-center px-0.5">
                  <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Education (Years)</label>
                  {fieldErrors.EDUCATION && <span className="text-[10px] text-red-500 font-bold">* {fieldErrors.EDUCATION}</span>}
                </div>
                <input 
                  type="number" 
                  className={`w-full h-12 bg-slate-50 border rounded-xl px-4 text-sm font-bold outline-none focus:bg-white focus:ring-4 transition-all ${fieldErrors.EDUCATION ? 'border-red-300 focus:border-red-500 focus:ring-red-500/10' : 'border-slate-200 focus:border-blue-500 focus:ring-blue-500/10'}`} 
                  placeholder="Total Active Years" 
                  value={formData.EDUCATION} 
                  onChange={(e) => setFormData({...formData, EDUCATION: e.target.value})} 
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-0.5">APOE genotype 1</label>
                <Select onValueChange={(v: string) => setFormData({...formData, APGEN1: v})} value={formData.APGEN1}>
                  <SelectTrigger className="h-12 bg-slate-50 border-slate-200 rounded-xl font-bold text-slate-700"><SelectValue placeholder="Select genotype" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="2">ε2</SelectItem>
                    <SelectItem value="3">ε3</SelectItem>
                    <SelectItem value="4">ε4</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest ml-0.5">APOE genotype 2</label>
                <Select onValueChange={(v: string) => setFormData({...formData, APGEN2: v})} value={formData.APGEN2}>
                  <SelectTrigger className="h-12 bg-slate-50 border-slate-200 rounded-xl font-bold text-slate-700"><SelectValue placeholder="Select genotype" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="2">ε2</SelectItem>
                    <SelectItem value="3">ε3</SelectItem>
                    <SelectItem value="4">ε4</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {error && <div className="text-red-500 bg-red-50 p-3 rounded-xl text-xs font-mono font-bold mt-6 border border-red-100">{error}</div>}
            {scans?.flair && FLAIR_NOTICE && !combinedModelError && <div className="text-amber-900 bg-amber-50 p-3 rounded-xl text-xs font-bold mt-6 border border-amber-300">{FLAIR_NOTICE}</div>}
            {combinedModelError && <div className="text-amber-900 bg-amber-50 p-3 rounded-xl text-xs font-bold mt-6 border border-amber-300">{combinedModelError}</div>}

            <div className="relative group">
              <Button
                onClick={handleStartAnalysis}
                disabled={isLoading || !isFormValid || !!combinedModelError}
                className={`w-full mt-10 h-14 font-bold rounded-xl shadow-lg flex items-center justify-center gap-2 transition-all text-sm tracking-wide ${
                  isLoading || !isFormValid || combinedModelError
                  ? 'bg-slate-200 text-slate-400 cursor-not-allowed shadow-none'
                  : 'bg-blue-600 hover:bg-blue-700 text-white scale-100 active:scale-95'
                }`}
              >
                {isLoading ? '⏳ Connecting Array Parameters…' : '→ Start Analysis Pipeline'}
              </Button>
              {(isLoading || !isFormValid || combinedModelError) && (
                <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-3 py-2 bg-slate-900 text-white text-xs font-bold rounded-lg opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none whitespace-nowrap shadow-lg">
                  {getButtonDisabledReason()}
                  <div className="absolute top-full left-1/2 -translate-x-1/2 -mt-1 border-4 border-transparent border-t-slate-900"></div>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  // =========================================================================
  // VIEW SCREEN 3: PIPELINE EXECUTION PROGRESS LOADER (REAL-TIME UPDATE STATE)
  // =========================================================================
  return (
    <div className="min-h-screen bg-[#f8fafc] flex flex-col items-center justify-center p-6 md:p-12 animate-in fade-in duration-300">
      <div className="mb-10 text-center">
        <div className="inline-flex p-4 bg-blue-600 rounded-2xl shadow-xl mb-6 shadow-blue-100 animate-bounce">
          <Brain className="w-12 h-12 text-white" />
        </div>
        <h1 className="text-3xl font-black text-slate-900 tracking-tight">AI Analysis in Progress</h1>
        <p className="text-slate-500 mt-2 text-base font-semibold">Running multi-model tensor compute arrays on structural scan elements...</p>
      </div>

      <div className="w-full max-w-2xl">
        <Card className="border-none shadow-2xl bg-white p-8 md:p-10 ring-1 ring-slate-100">
          <CardContent className="p-0 space-y-10">
            {error && <div className="text-red-500 font-mono font-bold bg-red-50 p-3 border border-red-100 rounded-xl text-xs">{error}</div>}
            
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  {!analysisResult ? (
                    <Loader2 className="w-6 h-6 text-blue-600 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-6 h-6 text-green-500 animate-in zoom-in" />
                  )}
                  <span className="font-bold text-slate-700 text-lg">
                    {analysisResult
                      ? "Analysis complete"
                      : serverStep
                        ? STEPS[serverStep].text
                        : "Uploading and checking the scan…"}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-slate-400 font-mono text-xs font-bold bg-slate-50 px-2.5 py-1 rounded-md border border-slate-100">
                  <Clock className="w-3.5 h-3.5 text-slate-400" />
                  <span>Est: 1–2 min</span>
                </div>
            </div>

            <div className="space-y-4">
              <Progress value={progress} className="h-3.5 bg-slate-100 transition-all duration-300" />
              <div className="flex justify-between items-start px-1 text-[10px] font-black uppercase tracking-widest transition-colors duration-500">
                <span className={progress >= 0 ? 'text-blue-600' : 'text-slate-300'}>Scan</span>
                <span className={progress >= 20 ? 'text-blue-600' : 'text-slate-300'}>Skull-stripping</span>
                <span className={progress >= 60 ? 'text-blue-600' : 'text-slate-300'}>Prediction</span>
                <span className={progress >= 66 ? 'text-blue-600' : 'text-slate-300'}>Explanations</span>
                <span className={analysisResult ? 'text-green-600 animate-pulse' : 'text-slate-300'}>Complete</span>
              </div>
            </div>

            <div className="flex justify-end pt-4 border-t border-slate-100">
              {error ? (
                <Button
                  onClick={onBack}
                  className="h-14 px-10 text-sm font-bold transition-all shadow-lg flex items-center gap-2 rounded-xl tracking-wide bg-slate-600 hover:bg-slate-700 text-white scale-100 hover:scale-105 active:scale-95"
                >
                  <ArrowLeft className="w-4 h-4" />
                  Go Back
                </Button>
              ) : (
                <Button
                  onClick={() => onComplete(analysisResult)}
                  disabled={!analysisResult}
                  className={`h-14 px-10 text-sm font-bold transition-all shadow-lg flex items-center gap-2 rounded-xl tracking-wide ${
                    analysisResult
                    ? 'bg-blue-600 hover:bg-blue-700 text-white scale-100 hover:scale-105 active:scale-95'
                    : 'bg-slate-200 text-slate-400 cursor-not-allowed shadow-none'
                  }`}
                >
                  View Dashboard <ArrowRight className="w-4 h-4" />
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}