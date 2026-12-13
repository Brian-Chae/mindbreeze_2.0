import { hrvLabel } from '../../lib/member-report/hrv-label';

const metricNotes = [
  ['움직임', '선이 올라간 구간에서 자세를 바꾸거나 몸을 움직였는지 떠올려 보세요.'],
  ['1분 동안 뛴 횟수', '처음과 마지막 구간에서 맥박이 얼마나 빨라지거나 느려졌는지 살펴보세요.'],
  [hrvLabel('rmssd'), '한 박동에서 다음 박동으로 넘어갈 때 맥박 간격이 얼마나 달라졌는지 살펴보세요.'],
  [hrvLabel('sdnn'), '같은 측정 구간 전체에서 맥박 간격이 평균을 중심으로 얼마나 퍼져 있었는지 살펴보세요.'],
  ['자율 신경 균형', '심장 박동 간격의 느린 변화와 빠른 변화의 비율로 본 흐름이에요. 이 흐름만으로 긴장이나 휴식의 정도를 알 수는 없어요.'],
  ['집중도', '집중과 관련된 뇌파의 흐름을 보며 주의를 어디에 두었는지 떠올려 보세요.'],
  ['이완도', '이완과 관련된 뇌파가 달라진 때와 몸이 편안하게 느껴진 때를 나란히 살펴보세요.'],
  ['감정 균형도', '양쪽 이마에서 기록한 신호의 차이를 봐요. 특정 감정을 뜻하지는 않아요.'],
  ['뇌파 1/f 기울기', '주파수에 따른 뇌파 세기의 기울기가 수업 중 어떻게 달라졌는지 봐요.'],
] as const;

export function ReportGuide({ audience, onSample }: { audience: 'coach' | 'member'; onSample?: () => void }) {
  return <section aria-label="리포트 안내" className="my-3 rounded-xl border border-gray-200 bg-white p-4 text-sm leading-relaxed text-gray-800">
    <p>{audience === 'coach' ? '회차 기록은 코치가 수업을 돌아볼 때 사용해요. 개인 리포트에는 수업 중 변화와 코치의 코멘트가 담겨요. 승인이 끝나면 해당 회원이 내 리포트 목록에서 읽을 수 있어요.' : '수업에서 느낀 점과 몸·마음의 변화를 돌아보는 개인 기록이에요. 승인이 끝나면 내 리포트 목록에서 읽을 수 있어요.'}</p>
    <details className="mt-2"><summary className="cursor-pointer py-2 font-semibold">지표 해석 안내</summary>
      <p>다른 사람과 비교하기보다 내 수업의 처음과 마지막을 비교해 보세요. 높거나 낮은 쪽이 더 좋은 것은 아니에요. 밴드를 착용하지 않았거나 신호가 부족한 구간은 해석하지 않아요.</p>
      <dl>{metricNotes.map(([name, note]) => <div key={name} className="mt-3"><dt className="font-semibold">{name}</dt><dd>{note}</dd></div>)}</dl>
    </details>
    {onSample && <button type="button" aria-haspopup="dialog" className="mt-1 min-h-[44px] font-semibold text-purple-800 underline" onClick={onSample}>샘플 리포트 보기</button>}
  </section>;
}
