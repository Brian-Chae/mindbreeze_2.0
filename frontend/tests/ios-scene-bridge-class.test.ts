// 회귀 방지(PR #373 사고): SceneDelegate 가 일반 CAPBridgeViewController 를 만들면 앱 로컬 플러그인 3종이 등록되지 않는다.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (p: string): string => readFileSync(resolve(process.cwd(), 'ios/App/App', p), 'utf8');

describe('iOS scene 루트 뷰컨트롤러 = MBBridgeViewController', () => {
  const scene = read('SceneDelegate.swift');
  it('SceneDelegate 는 CAPBridgeViewController() 를 직접 만들지 않는다', () => {
    expect(scene).not.toMatch(/=\s*CAPBridgeViewController\(\)/);
  });
  it('SceneDelegate 는 스토리보드 초기 뷰컨트롤러/MBBridgeViewController 를 루트로 쓴다', () => {
    expect(scene).toContain('makeRootViewController()');
    expect(scene).toContain('instantiateInitialViewController');
    expect(scene).toContain('MBBridgeViewController');
  });
  it('Main.storyboard 의 초기 뷰컨트롤러 클래스는 MBBridgeViewController', () => {
    expect(read('Base.lproj/Main.storyboard')).toContain('customClass="MBBridgeViewController"');
  });
  it('MBBridgeViewController 가 앱 로컬 플러그인 3종을 등록한다', () => {
    const vc = read('Measurement/MBBridgeViewController.swift');
    for (const p of ['NativeMeasurementPlugin()', 'NativeAudioRecorderPlugin()', 'AppSettingsPlugin()']) expect(vc).toContain(`registerPluginInstance(${p})`);
  });
});
