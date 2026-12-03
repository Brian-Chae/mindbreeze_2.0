// SDD-338 F1 — 물결 캔버스 React 래퍼. 옵션이 바뀌면 엔진에 반영하고, 언마운트 시 정리한다.
import { useEffect, useRef } from 'react';
import { RippleWaves, type WaveMode } from '../../../lib/ai-meditation/waves';

export interface WaveCanvasProps {
  mode?: WaveMode;
  breath?: boolean;
  calm?: boolean;
  scale?: number;
  seed?: number;
  /** 소리 크기 원천(0~1). */
  source?: (() => number) | null;
  height: number;
  className?: string;
}

export function WaveCanvas({ mode = 'speak', breath = false, calm = false, scale = 1, seed = 1, source = null, height, className }: WaveCanvasProps) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const engine = useRef<RippleWaves | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return undefined;
    const eng = new RippleWaves(canvas, { mode, breath, calm, scale, seed });
    engine.current = eng;
    return () => { eng.destroy(); engine.current = null; };
    // 엔진은 마운트 시 한 번 만든다. 이후 변화는 아래 효과에서 반영한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calm, scale, seed]);

  // 엔진이 다시 만들어지면(calm·scale·seed 변경) 현재 옵션을 다시 적용한다.
  useEffect(() => { engine.current?.setMode(mode); }, [mode, calm, scale, seed]);
  useEffect(() => { engine.current?.setBreath(breath); }, [breath, calm, scale, seed]);
  useEffect(() => { engine.current?.setSource(source); }, [source, calm, scale, seed]);

  return <canvas ref={ref} className={`aim-pf${className ? ` ${className}` : ''}`} style={{ height }} aria-hidden="true" />;
}
