import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Group, Stack, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';

type Status = 'starting' | 'scanning' | 'denied' | 'unsupported' | 'error';

interface Detector {
  detect: (v: HTMLVideoElement) => Promise<{ rawValue: string }[]>;
}
type DetectorCtor = new (opts?: { formats?: string[] }) => Detector;

const MIN_GAP_MS = 800;
const SAME_CODE_MS = 2000;
const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code'];

// قراءة الباركود بكاميرا الجهاز: BarcodeDetector الأصلي إن وُجد وإلا مكتبة zxing (تُحمَّل عند الحاجة فقط).
// Reads barcodes with the device camera: native BarcodeDetector when present, otherwise zxing (loaded only on demand).
export const CameraScanner = ({
  onDetect,
  continuous = false,
}: {
  onDetect: (code: string) => void;
  // يبقى المسح شغّالاً بعد كل قراءة. Keep scanning after each read.
  continuous?: boolean;
}) => {
  const { t } = useTranslation();
  const video = useRef<HTMLVideoElement>(null);
  const [status, setStatus] = useState<Status>('starting');
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const [torchOn, setTorchOn] = useState(false);
  // نافذة كاميرا صغيرة مدمجة افتراضيًا حتى لا تهيمن على شاشة العدّ، وتُكبَّر عند الحاجة.
  // A small embedded camera window by default so it never dominates the count screen; expandable on demand.
  const [expanded, setExpanded] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  // مرجع للدالة كي لا تعيد الكاميرا التشغيل مع كل رسم. A ref so the camera does not restart on every render.
  const cb = useRef(onDetect);
  cb.current = onDetect;
  const cont = useRef(continuous);
  cont.current = continuous;

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let stopZxing: (() => void) | null = null;
    let last = { code: '', at: 0 };
    const done = (code: string) => {
      if (stopped || !code) return;
      const at = Date.now();
      if (cont.current) {
        // فاصل أدنى بين قراءتين، ولا يُعاد الرمز نفسه قبل ثانيتين: الكاميرا ترى الباركود عشرات المرات وهو أمامها.
        // A minimum gap between reads, and the same code is not repeated within 2 s: the camera sees a barcode dozens of times while it stays in front.
        if (at - last.at < MIN_GAP_MS || (code === last.code && at - last.at < SAME_CODE_MS))
          return;
        last = { code, at };
      } else {
        stopped = true;
      }
      cb.current(code);
    };
    const run = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setStatus('unsupported');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
      } catch (e) {
        const name = (e as { name?: string }).name;
        setStatus(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'error');
        return;
      }
      if (stopped) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      const el = video.current;
      if (!el) return;
      trackRef.current = stream.getVideoTracks?.()[0] ?? stream.getTracks()[0] ?? null;
      const caps = trackRef.current?.getCapabilities?.() as { torch?: boolean } | undefined;
      setTorchSupported(Boolean(caps?.torch));
      el.srcObject = stream;
      await el.play().catch(() => undefined);
      setStatus('scanning');
      const Native = (window as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;
      if (Native) {
        const det = new Native({ formats: FORMATS });
        timer = setInterval(() => {
          void det
            .detect(el)
            .then((r) => done(r[0]?.rawValue ?? ''))
            .catch(() => undefined);
        }, 200);
      } else {
        try {
          const { BrowserMultiFormatReader } = await import('@zxing/browser');
          if (stopped) return;
          const reader = new BrowserMultiFormatReader();
          const controls = await reader.decodeFromStream(stream, el, (result) => {
            if (result) done(result.getText());
          });
          stopZxing = () => controls.stop();
        } catch {
          setStatus('error');
        }
      }
    };
    void run();
    return () => {
      stopped = true;
      if (timer) clearInterval(timer);
      stopZxing?.();
      stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, []);

  if (status === 'denied' || status === 'unsupported' || status === 'error') {
    return (
      <Alert color="red" role="alert">
        {t(`count.camera.${status}`)}
      </Alert>
    );
  }
  const toggleTorch = async () => {
    const track = trackRef.current;
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };
  return (
    <Stack align="center" gap="xs">
      <div
        style={{
          position: 'relative',
          width: expanded ? '100%' : 'min(340px, 100%)',
          transition: 'width 200ms ease',
        }}
      >
        <video
          ref={video}
          muted
          playsInline
          aria-label={t('count.camera.preview')}
          style={{
            width: '100%',
            aspectRatio: '4 / 3',
            maxHeight: expanded ? '60vh' : '255px',
            objectFit: 'cover',
            borderRadius: 12,
            background: 'black',
            display: 'block',
          }}
        />
        {/* خط مسح ذهبي فوق المعاينة. A gold scan line over the preview. */}
        <div
          aria-hidden
          style={{
            position: 'absolute',
            left: '8%',
            right: '8%',
            top: '50%',
            height: 3,
            borderRadius: 2,
            background: 'var(--mantine-color-yellow-5)',
            boxShadow: '0 0 12px var(--mantine-color-yellow-5)',
          }}
        />
      </div>
      <Group justify="space-between" style={{ width: expanded ? '100%' : 'min(340px, 100%)' }}>
        <Text c="dimmed" size="sm" role="status">
          {t(status === 'starting' ? 'count.camera.starting' : 'count.camera.aim')}
        </Text>
        <Group gap="xs">
          <Button size="md" variant="default" onClick={() => setExpanded((v) => !v)}>
            {t(expanded ? 'count.camera.shrink' : 'count.camera.expand')}
          </Button>
          {torchSupported && (
            <Button
              size="md"
              variant={torchOn ? 'filled' : 'default'}
              onClick={() => void toggleTorch()}
            >
              {t(torchOn ? 'count.camera.torchOff' : 'count.camera.torchOn')}
            </Button>
          )}
        </Group>
      </Group>
    </Stack>
  );
};
