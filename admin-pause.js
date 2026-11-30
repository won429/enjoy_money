// 모임비 전체 일시중단 관리. 설정의 모양과 규칙은 meeting-pause.js 를 따른다.
// 회비 내역(dues_status)과 다른 문서에 저장하므로 회비 저장이나 백업 복원의 영향을 받지 않는다.
(function (root) {
    'use strict';
    const shared = root?.EnjoyDuesPause || (typeof require === 'function' ? require('./meeting-pause.js') : null);
    const FIRST_MONTH = '2025-10';
    const keyOf = (year, month) => `${year}-${String(month).padStart(2, '0')}`;
    const currentKey = now => keyOf(now.getFullYear(), now.getMonth() + 1);
    const label = key => { const [year, month] = key.split('-').map(Number); return `${year}년 ${month}월`; };
    const same = (a, b) => !!a && !!b && a.start === b.start && a.end === b.end;
    const sameList = (a, b) => a.length === b.length && a.every((item, index) => same(item, b[index]));
    const includes = (periods, key) => periods.some(item => item.start <= key && (item.end === null || key <= item.end));

    function applyPeriod(periods, original, next) {
        if (next.start < FIRST_MONTH) throw new Error('시작 월은 2025년 10월부터 선택할 수 있어요.');
        if (next.end !== null && next.end < next.start) throw new Error('종료 월은 시작 월과 같거나 그 이후여야 해요.');
        const result = shared.parse({ periods: [...periods.filter(item => !same(item, original)), next] });
        if (!result) throw new Error('시작 월과 종료 월을 확인해 주세요.');
        return result;
    }

    // resumeKey 달부터 다시 납부한다. 이미 쉰 달은 기록으로 남긴다.
    function resumePeriod(periods, period, resumeKey) {
        return periods.flatMap(item => {
            if (!same(item, period)) return [item];
            if (resumeKey <= item.start) return [];
            let end = item.start;
            while (shared.nextKey(end) < resumeKey) end = shared.nextKey(end);
            return [{ start: item.start, end }];
        });
    }

    // 지금 진행 중이거나 예정된 기간만 수정한다. 끝난 기간은 건드리지 않는다.
    function editablePeriod(periods, now = new Date()) {
        return periods.find(item => item.end === null || item.end >= currentKey(now)) || null;
    }

    function affectedMonths(before, after, now = new Date()) {
        const result = { payable: [], paused: [] };
        for (let key = FIRST_MONTH; key <= currentKey(now); key = shared.nextKey(key)) {
            if (includes(before, key) === includes(after, key)) continue;
            result[includes(before, key) ? 'payable' : 'paused'].push(key);
        }
        return result;
    }

    function readPeriods(snapshot) {
        if (!snapshot.exists()) return shared.defaults();
        const periods = shared.parse(snapshot.data());
        if (!periods) throw new Error('저장된 일시중단 설정의 형식이 올바르지 않아요. Firebase에서 dues_pause 문서를 확인해 주세요.');
        return periods;
    }

    async function save(api, base, next) {
        const user = api?.user();
        if (!user) throw new Error('Google 로그인 후 다시 저장해 주세요.');
        return api.transaction(async tx => {
            const reference = api.doc('meeting_account', 'dues_pause');
            const current = readPeriods(await tx.get(reference));
            if (api.user()?.uid !== user.uid) throw new Error('로그인 계정이 변경됐어요. 다시 확인해 주세요.');
            if (!sameList(current, base)) throw new Error('일시중단 설정이 다른 화면에서 변경됐어요. 최신 설정을 확인한 후 다시 저장해 주세요.');
            tx.set(reference, { periods: next, updatedAt: api.serverTimestamp(), updatedBy: user.uid }, { merge: true });
            return next;
        });
    }

    if (typeof module === 'object' && module.exports) module.exports = { applyPeriod, resumePeriod, editablePeriod, affectedMonths, save };
    if (!root?.document) return;

    // latest: 서버의 최신 설정, base: 지금 편집을 시작한 시점의 설정
    let latest = null, base = null, draft = null, dirty = false, saving = false, error = '', unsubscribe = null, revision = 0;
    const element = id => root.document.getElementById(id);
    const escape = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

    function resetDraft() {
        base = latest;
        const period = base && editablePeriod(base);
        const month = currentKey(new Date());
        draft = period ? { start: period.start, end: period.end || period.start, forever: period.end === null } : { start: month, end: month, forever: false };
        dirty = false;
    }

    function monthSelect(name, text, key, disabled) {
        const [year, month] = key.split('-').map(Number);
        const last = Math.max(new Date().getFullYear() + 3, year);
        const years = Array.from({ length: last - 2024 }, (_, index) => 2025 + index);
        const options = (values, selected, unit) => values.map(value => `<option value="${value}" ${value === selected ? 'selected' : ''}>${value}${unit}</option>`).join('');
        const off = disabled ? 'disabled' : '';
        return `<fieldset class="min-w-0 ${disabled ? 'opacity-40' : ''}"><legend class="text-[10.5px] font-bold text-gray-400 mb-1.5">${text}</legend><div class="flex gap-1.5">
            <select data-pause="${name}-year" aria-label="${text} 연도" class="fld flex-1 min-w-0 h-10 px-1.5 text-xs" ${off}>${options(years, year, '년')}</select>
            <select data-pause="${name}-month" aria-label="${text}" class="fld flex-1 min-w-0 h-10 px-1.5 text-xs" ${off}>${options(Array.from({ length: 12 }, (_, index) => index + 1), month, '월')}</select>
        </div></fieldset>`;
    }

    function render() {
        const box = element('admin-dues-pause');
        if (!box) return;
        renderMonth();
        if (!latest) {
            box.innerHTML = `<p class="text-[11px] text-gray-400 leading-relaxed" role="status">${escape(error) || 'DB에 로그인하면 일시중단 설정을 불러와요.'}</p>`;
            return;
        }
        const now = new Date(), month = currentKey(now);
        const period = editablePeriod(base, now);
        const active = !!period && period.start <= month;
        const status = active ? '일시중단 중' : period ? '일시중단 예정' : '정상 납부 중';
        const resumeKeys = !active ? [] : [month, shared.nextKey(month)].filter(key => period.end === null || key <= period.end);
        const off = saving ? 'disabled' : '';
        box.innerHTML = `
            <div class="flex items-start justify-between gap-3 mb-3">
                <div class="min-w-0"><strong class="block text-[13px] ${period ? 'text-amber-400' : 'text-gray-200'}">${status}</strong>
                <span class="block text-[11px] text-gray-400 mt-0.5 leading-snug">${period ? shared.describe(period, now).range : '매달 모임비를 납부해요.'}</span></div>
                ${dirty ? '<span class="shrink-0 text-[10px] font-bold text-blue-400">저장 전</span>' : ''}
            </div>
            <div class="grid grid-cols-2 gap-2">${monthSelect('start', '시작 월', draft.start, saving)}${monthSelect('end', '종료 월', draft.end, saving || draft.forever)}</div>
            <label class="flex items-center gap-2 mt-2 py-2 text-xs font-bold text-gray-200"><input type="checkbox" data-pause="forever" class="w-4 h-4 accent-blue-500" ${draft.forever ? 'checked' : ''} ${off}>무기한 (종료 월 없음)</label>
            <p class="text-[10px] text-gray-500 leading-relaxed mb-3">시작 월부터 종료 월까지 모임비를 받지 않아요. 중단 전 미납액과 부과금은 그대로 남아요. 맨 아래 '변경 내용 저장하기'와는 따로 저장돼요.</p>
            <button type="button" data-pause="save" class="w-full min-h-[44px] bg-blue-500 text-white font-bold rounded-xl text-xs disabled:opacity-40" ${saving || (period && !dirty) ? 'disabled' : ''}>${saving ? '저장 중…' : period ? '변경한 기간 저장' : '일시중단 설정'}</button>
            ${period ? `<div class="mt-3 pt-3 border-t border-white/5">${active ? `
                <label for="admin-pause-resume" class="block text-[10.5px] font-bold text-gray-400 mb-1.5">납부를 다시 시작할 달</label>
                <div class="flex gap-1.5"><select id="admin-pause-resume" class="fld flex-1 min-w-0 h-11 px-2 text-xs" ${off}>${resumeKeys.slice().reverse().map(key => `<option value="${key}">${label(key)} 모임비부터</option>`).join('')}</select>
                <button type="button" data-pause="resume" class="shrink-0 min-h-[44px] px-3 bg-[#3C3C3E] text-gray-200 font-bold rounded-xl text-xs disabled:opacity-40" ${off}>중단 해제</button></div>` : `
                <button type="button" data-pause="cancel" class="w-full min-h-[44px] bg-[#3C3C3E] text-gray-200 font-bold rounded-xl text-xs disabled:opacity-40" ${off}>예정된 중단 취소</button>`}</div>` : ''}
            ${error ? `<p class="mt-2 text-[11px] text-red-400 leading-relaxed" role="alert">${escape(error)}</p>` : ''}`;
    }

    // 보고 있는 달이 중단된 달이면 멤버별 '중단' 버튼과 헷갈리지 않게 안내한다.
    function renderMonth() {
        const box = element('admin-dues-pause-month');
        if (!box) return;
        const key = keyOf(root.currentDuesYear, root.currentDuesMonth);
        const paused = !!latest && includes(latest, key);
        box.hidden = !paused;
        box.textContent = paused ? `${label(key)}은 전체 일시중단된 달이에요. 안 낸 멤버는 '미납'으로 두면 앱에 '일시중단'으로 나와요. 멤버별 '중단'을 누르면 이전 부과금이 빠질 수 있어요.` : '';
    }

    function confirmChange(next) {
        const changed = affectedMonths(base, next);
        const lines = [];
        if (changed.payable.length) lines.push(`다시 납부해야 하는 달: ${changed.payable.map(label).join(', ')}\n안 낸 멤버는 미납이 되고 부과금이 붙을 수 있어요.`);
        if (changed.paused.length) lines.push(`모임비를 받지 않게 되는 달: ${changed.paused.map(label).join(', ')}`);
        const period = editablePeriod(next);
        const summary = period ? `일시중단 기간: ${shared.describe(period).range}` : '일시중단을 해제합니다.';
        return root.confirm([summary, ...lines, '저장하면 앱에 바로 적용돼요. 계속할까요?'].join('\n\n'));
    }

    async function commit(build) {
        if (saving || !latest) return;
        error = '';
        try {
            const next = build();
            if (!confirmChange(next)) return;
            saving = true;
            render();
            const before = revision;
            const saved = await save(root.adminPauseDb, base, next);
            // 저장하는 동안 새 설정을 받았거나 로그아웃했다면 그 상태를 유지한다.
            if (revision === before) latest = saved;
            resetDraft();
            root.alert('일시중단 설정을 저장했어요.');
        } catch (reason) {
            console.error(reason);
            error = reason?.code === 'permission-denied' ? '저장할 권한이 없어요. 로그인한 계정을 확인해 주세요.' : reason?.message || '저장하지 못했어요. 연결을 확인해 주세요.';
            // 다른 화면에서 바뀐 경우에는 최신 설정에서 다시 시작한다.
            if (!sameList(latest || [], base || [])) resetDraft();
        } finally {
            saving = false;
            render();
        }
    }

    function change(event) {
        const name = event.target?.dataset?.pause;
        if (!draft || saving || !name) return;
        if (name === 'forever') draft.forever = event.target.checked;
        else {
            const [field, unit] = name.split('-');
            if (!['start', 'end'].includes(field)) return;
            const [year, month] = draft[field].split('-').map(Number);
            draft[field] = unit === 'year' ? keyOf(Number(event.target.value), month) : keyOf(year, Number(event.target.value));
        }
        dirty = true;
        error = '';
        render();
        element('admin-dues-pause').querySelector(`[data-pause="${name}"]`)?.focus();
    }

    function click(event) {
        const action = event.target?.closest?.('button[data-pause]')?.dataset.pause;
        const period = base && editablePeriod(base);
        if (action === 'save') commit(() => applyPeriod(base, period, { start: draft.start, end: draft.forever ? null : draft.end }));
        else if (action === 'resume' && period) { const key = element('admin-pause-resume').value; commit(() => resumePeriod(base, period, key)); }
        else if (action === 'cancel' && period) commit(() => resumePeriod(base, period, period.start));
    }

    const panel = element('admin-dues-pause');
    if (panel) { panel.addEventListener('change', change); panel.addEventListener('click', click); }

    function stop() {
        if (unsubscribe) unsubscribe();
        unsubscribe = null;
        revision++;
        latest = base = draft = null;
        dirty = false;
        error = '';
        render();
    }
    function start() {
        if (unsubscribe || !root.adminPauseDb?.user()) return;
        error = '';
        unsubscribe = root.adminPauseDb.subscribe(snapshot => {
            // 서버에서 확인한 설정만 편집할 수 있다.
            if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
            revision++;
            try {
                latest = readPeriods(snapshot);
                error = '';
                if (!saving && (!dirty || !base)) resetDraft();
            } catch (reason) {
                latest = base = draft = null;
                dirty = false;
                error = reason.message;
            }
            render();
        }, reason => {
            console.error(reason);
            stop();
            error = '일시중단 설정을 불러오지 못했어요. 로그인 계정의 권한과 연결을 확인해 주세요.';
            render();
        });
    }
    root.adminDuesPause = { start, stop, renderMonth };
    render();
})(typeof window === 'object' ? window : null);
