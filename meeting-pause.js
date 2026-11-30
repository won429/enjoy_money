// 모임비 전체 일시중단 설정 (월 단위).
//
// 관리자페이지는 Firestore 문서 meeting_account/dues_pause 에 아래 모양으로 저장한다.
//   { periods: [{ start: '2026-11', end: '2027-01' }] }
//   - start, end: 'YYYY-MM'. 두 달 모두 중단에 포함된다.
//   - end: null 이면 무기한.
// 중단을 풀 때는 기간을 지우지 말고 end 를 마지막으로 쉰 달로 바꾼다.
// 기간을 지우면 쉬었던 달이 미납으로 계산되고 부과금이 붙는다.
// 문서가 아직 없으면 DEFAULT 를 사용한다.
(function (root) {
    'use strict';
    const DEFAULT = Object.freeze([Object.freeze({ start: '2026-11', end: null })]);
    const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
    let periods = DEFAULT;

    const keyOf = (year, month) => `${year}-${String(month).padStart(2, '0')}`;
    const split = key => key.split('-').map(Number);
    function nextKey(key) {
        const [year, month] = split(key);
        return month === 12 ? keyOf(year + 1, 1) : keyOf(year, month + 1);
    }

    // 형식이 잘못된 설정은 null 을 돌려준다. 겹치거나 이어지는 기간은 하나로 합친다.
    function parse(raw) {
        if (!raw || !Array.isArray(raw.periods)) return null;
        const valid = raw.periods.every(item => item && typeof item.start === 'string' && MONTH.test(item.start) &&
            (item.end === null || (typeof item.end === 'string' && MONTH.test(item.end) && item.end >= item.start)));
        if (!valid) return null;
        const merged = [];
        raw.periods.map(({ start, end }) => ({ start, end })).sort((a, b) => a.start.localeCompare(b.start)).forEach(item => {
            const last = merged[merged.length - 1];
            if (last && (last.end === null || item.start <= nextKey(last.end))) {
                if (last.end !== null && (item.end === null || item.end > last.end)) last.end = item.end;
            } else merged.push(item);
        });
        return merged;
    }

    // 잘못된 설정이 들어오면 마지막 정상 설정을 유지한다.
    function set(raw) {
        const next = parse(raw);
        if (!next) return false;
        periods = next;
        return true;
    }
    function reset() { periods = DEFAULT; }
    function periodAt(year, month) {
        const key = keyOf(year, month);
        return periods.find(item => item.start <= key && (item.end === null || key <= item.end)) || null;
    }
    const isPaused = (year, month) => !!periodAt(year, month);
    function isFirstMonth(year, month) {
        const period = periodAt(year, month);
        return !!period && period.start === keyOf(year, month);
    }

    const fullLabel = key => { const [year, month] = split(key); return `${year}년 ${month}월`; };
    function describe(period, now = new Date()) {
        if (period.end === null) return { range: `${fullLabel(period.start)}부터 · 무기한`, resume: '다시 시작하는 달은 아직 정해지지 않았어요' };
        const resume = nextKey(period.end);
        const resumed = keyOf(now.getFullYear(), now.getMonth() + 1) >= resume;
        return {
            range: period.start === period.end ? fullLabel(period.start) : `${fullLabel(period.start)} ~ ${fullLabel(period.end)}`,
            resume: `${fullLabel(resume)} 모임비부터 다시 시작${resumed ? '했어요' : '해요'}`
        };
    }
    function noticeWhen(period, now = new Date()) {
        const label = key => { const [year, month] = split(key); return year === now.getFullYear() ? `${month}월` : fullLabel(key); };
        if (period.end === null) return `${label(period.start)}부터`;
        if (period.start === period.end) return `${label(period.start)} 한 달 동안`;
        return `${label(period.start)}부터 ${label(period.end)}까지`;
    }

    const defaults = () => DEFAULT.map(item => ({ ...item }));

    const api = { parse, defaults, nextKey, set, reset, periodAt, isPaused, isFirstMonth, describe, noticeWhen };
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.EnjoyDuesPause = api;
})(typeof window === 'object' ? window : null);
