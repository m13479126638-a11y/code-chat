        /* ================= UID 账户、动态语言与全局 AI 头像 =================
           账户状态属于 UID；会话、上传和 frontend_config 属于当前用户名档案。 */
        let accountStateReady = false;

        function populateAccountLanguages() {
            const uiSelect = $('selUiLanguage'), replySelect = $('selReplyLang');
            if (!uiSelect || !replySelect) return;
            const uiValue = (S.account && S.account.language) || 'zh';
            const replyValue = (S.account && S.account.replyLang) || 'zh';
            uiSelect.replaceChildren();
            replySelect.replaceChildren();
            for (const language of LANGUAGES) {
                uiSelect.appendChild(new Option(language.nativeName || language.code, language.code));
                replySelect.appendChild(new Option(language.nativeName || language.promptName || language.code, language.code));
            }
            if (LANGUAGES.length && !LANGUAGES.some(x => x.code === uiValue)) S.account.language = LANGUAGES[0].code;
            if (LANGUAGES.length && !LANGUAGES.some(x => x.code === replyValue)) S.account.replyLang = LANGUAGES[0].code;
            uiSelect.value = S.account.language || 'zh';
            replySelect.value = S.account.replyLang || 'zh';
        }

        function renderAccountSettings() {
            const account = S.account || (S.account = freshState().account);
            populateAccountLanguages();
            if ($('inpAccountUid')) $('inpAccountUid').value = account.uid || '';
            if ($('inpAccountName')) $('inpAccountName').value = account.currentName || 'User';
            if ($('selUiLanguage')) $('selUiLanguage').value = account.language || 'zh';
            if ($('selReplyLang')) $('selReplyLang').value = account.replyLang || 'zh';
            const preview = $('aiAvatarPreview'), fallback = $('aiAvatarFallback');
            if (preview) {
                preview.hidden = !account.aiAvatar;
                if (account.aiAvatar) preview.src = account.aiAvatar;
                else preview.removeAttribute('src');
            }
            if (fallback) fallback.hidden = !!account.aiAvatar;
        }

        async function initializeAccountState() {
            if (accountStateReady) { renderAccountSettings(); return true; }
            if (!LANGUAGES.length && typeof uiDescriptionReady !== 'undefined') await uiDescriptionReady;
            const response = await fetch('/host/session', { cache: 'no-store' });
            const identity = await response.json().catch(() => ({}));
            if (!response.ok || !identity.success || !/^[0-9a-f]{64}$/.test(identity.uid || '')) {
                throw new Error(identity.error || (t('system.uidReadFailed', 'UID 读取失败：HTTP ') + response.status));
            }
            const state = await coreApi('/api/account/state', {}, 'GET');
            const saved = state.account || {};
            S.account = Object.assign(freshState().account, saved, {
                uid: identity.uid,
                uidHash: identity.uidHash || '',
                currentName: String(saved.currentName || 'User').trim() || 'User'
            });
            S.settings.replyLang = S.account.replyLang || 'zh';
            accountStateReady = true;
            renderAccountSettings();
            applyUiLanguage();
            return true;
        }

        async function saveAccountChanges(changes) {
            const result = await coreApi('/api/account/state', { account: changes }, 'POST', 30000);
            S.account = Object.assign(S.account || freshState().account, result.account || {});
            S.settings.replyLang = S.account.replyLang || 'zh';
            accountStateReady = true;
            renderAccountSettings();
            applyUiLanguage();
            if (typeof renderChat === 'function') renderChat();
            return S.account;
        }

        function accountStatus(text, isError) {
            const el = $('accountStatus');
            if (!el) return;
            el.textContent = text || '';
            el.style.color = isError ? '#FF453A' : '#30D158';
        }

        async function saveSystemSettings() {
            const name = String(($('inpAccountName') || {}).value || '').trim();
            if (!name || name.length > 32 || /[\x00-\x1f\x7f]/.test(name)) {
                accountStatus(t('system.invalidName', '用户名称须为 1–32 个可打印字符'), true);
                return;
            }
            const changes = {
                currentName: name,
                language: ($('selUiLanguage') || {}).value || 'zh',
                replyLang: ($('selReplyLang') || {}).value || 'zh'
            };
            const nameChanged = name !== currentUserName();
            if (nameChanged && !confirm(t('system.switchConfirm', '切换到用户「{name}」？该名称拥有独立对话；切回原名可恢复。').replace('{name}', name))) return;
            const button = $('btnSaveAccount');
            if (button) button.disabled = true;
            accountStatus(t('common.saving', '正在保存…'), false);
            try {
                if (nameChanged) {
                    if (S.running) stopRunning();
                    save();
                    if (!(await flushSave())) throw new Error(_persistenceError || t('system.profileNotSaved', '当前档案尚未保存'));
                }
                await saveAccountChanges(changes);
                accountStatus(t('common.saved', '已保存'), false);
                if (nameChanged) {
                    accountStateReady = false;
                    backendStateReady = false;
                    location.reload();
                }
            } catch (e) {
                accountStatus(((e && e.message) || String(e)), true);
            } finally {
                if (button) button.disabled = false;
            }
        }

        function readImageFile(file) {
            return new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onerror = () => reject(new Error(t('system.imgReadFailed', '图片读取失败')));
                reader.onload = () => {
                    const image = new Image();
                    image.onerror = () => reject(new Error(t('system.imgParseFailed', '图片解析失败')));
                    image.onload = () => {
                        const canvas = document.createElement('canvas');
                        canvas.width = 128;
                        canvas.height = 128;
                        const ctx = canvas.getContext('2d');
                        const side = Math.min(image.width, image.height);
                        ctx.drawImage(image, (image.width - side) / 2, (image.height - side) / 2,
                            side, side, 0, 0, 128, 128);
                        resolve(canvas.toDataURL('image/png'));
                    };
                    image.src = String(reader.result || '');
                };
                reader.readAsDataURL(file);
            });
        }

        async function logoutCurrentAccount() {
            if (!confirm(t('system.logoutConfirm', '退出并注销当前 UID？再次访问需要重新审批；聊天和设置不会被删除。'))) return;
            const button = $('btnLogout');
            if (button) button.disabled = true;
            try {
                if (S.running) stopRunning();
                save();
                if (coreConnected && backendStateReady && !(await flushSave())) {
                    throw new Error(_persistenceError || t('system.dataNotSaved', '仍有数据未保存'));
                }
                const response = await fetch('/host/access/logout', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
                });
                const result = await response.json().catch(() => ({}));
                if (!response.ok || !result.success) throw new Error(result.error || ('HTTP ' + response.status));
                accountStateReady = false;
                backendStateReady = false;
                coreConnected = false;
                location.replace('/');
            } catch (e) {
                alert(t('system.logoutFailed', '注销失败：') + ((e && e.message) || String(e)));
                if (button) button.disabled = false;
            }
        }

        function bindAccountSettings() {
            if ($('btnSaveAccount')) $('btnSaveAccount').addEventListener('click', saveSystemSettings);
            if ($('btnGenLoginCred')) $('btnGenLoginCred').addEventListener('click', requestLoginCredential);
            if ($('btnCopyPassKey')) $('btnCopyPassKey').addEventListener('click', copyCurrentPassKey);
            if ($('btnCopyUid')) $('btnCopyUid').addEventListener('click', async () => {
                const uid = (S.account && S.account.uid) || '';
                if (!uid) return;
                try {
                    await navigator.clipboard.writeText(uid);
                    accountStatus(t('common.copied', '已复制'), false);
                } catch (e) {
                    const input = $('inpAccountUid');
                    if (input) { input.focus(); input.select(); }
                    accountStatus(t('system.copyManual', '请手动复制已选中的 UID'), true);
                }
            });
            if ($('btnChooseAiAvatar') && $('inpAiAvatar')) $('btnChooseAiAvatar').addEventListener('click', () => $('inpAiAvatar').click());
            if ($('inpAiAvatar')) $('inpAiAvatar').addEventListener('change', async event => {
                const file = event.target.files && event.target.files[0];
                event.target.value = '';
                if (!file) return;
                if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 10 * 1024 * 1024) {
                    accountStatus(t('system.avatarInvalid', '请选择 10 MiB 内的 PNG、JPEG 或 WebP 图片'), true);
                    return;
                }
                try {
                    accountStatus(t('common.saving', '正在保存…'), false);
                    const dataUrl = await readImageFile(file);
                    if (dataUrl.length > 2 * 1024 * 1024) throw new Error(t('system.avatarTooBig', '头像编码后超过 2 MiB'));
                    await saveAccountChanges({ aiAvatar: dataUrl });
                    accountStatus(t('common.saved', '已保存'), false);
                } catch (e) { accountStatus(((e && e.message) || String(e)), true); }
            });
            if ($('btnRemoveAiAvatar')) $('btnRemoveAiAvatar').addEventListener('click', async () => {
                try { await saveAccountChanges({ aiAvatar: '' }); accountStatus(t('common.saved', '已保存'), false); }
                catch (e) { accountStatus(((e && e.message) || String(e)), true); }
            });
            if ($('btnLogout')) $('btnLogout').addEventListener('click', logoutCurrentAccount);
        }

        async function copyCurrentPassKey() {
            let key = '';
            try { key = localStorage.getItem('codechat-host-access-v1') || ''; } catch (e) {}
            if (!key) {
                try { const r = await fetch('/host/current-key', { cache: 'no-store' }); const d = await r.json(); if (d && d.key) key = d.key; } catch (e) {}
            }
            if (!key) { accountStatus(t('credGen.noKey', '未找到当前通行证密钥'), true); return; }
            try {
                await navigator.clipboard.writeText(key);
                accountStatus(t('common.copied', '已复制'), false);
            } catch (e) { accountStatus(t('credGen.keyValue', '通行证密钥') + '：' + key, false); }
        }

        function setCredGenStatus(text, isError, downloadUrl) {
            const el = $('loginCredGenStatus');
            if (!el) return;
            el.textContent = text || '';
            el.style.color = isError ? '#dc2626' : '';
            if (downloadUrl) {
                el.appendChild(document.createTextNode(' '));
                const a = document.createElement('a');
                a.href = downloadUrl;
                a.textContent = t('credGen.manualDownload', '点击手动重新下载');
                a.style.marginLeft = '6px';
                el.appendChild(a);
            }
        }

        async function requestLoginCredential() {
            const btn = $('btnGenLoginCred');
            if (btn && btn.disabled) return;
            if (btn) btn.disabled = true;
            try {
                setCredGenStatus(t('credGen.requesting', '正在向 CodeChat 申请生成凭证…'), false);
                const r = await fetch('/host/credential/gen-request', {
                    method: 'POST', credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ userName: currentUserName() })
                });
                const d = await r.json().catch(() => ({}));
                if (!r.ok || !d.success) throw new Error(d.error || ('HTTP ' + r.status));
                setCredGenStatus(t('credGen.waitConsole', '已提交申请：请到 CodeChat.exe 控制台输入 y 同意生成，输入 n 拒绝（5 分钟内有效）。'), false);
                const started = Date.now();
                const poll = async () => {
                    if (Date.now() - started > 310000) {
                        setCredGenStatus(t('credGen.timeout', '申请已超时，请重新点击申请生成登录凭证。'), true);
                        if (btn) btn.disabled = false;
                        return;
                    }
                    try {
                        const pr = await fetch('/host/credential/gen-status', {
                            method: 'POST', credentials: 'same-origin',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ requestId: d.requestId })
                        });
                        const pd = await pr.json().catch(() => ({}));
                        if (pd.status === 'approved' && pd.downloadUrl) {
                            setCredGenStatus(t('credGen.approved', '控制台已通过，正在发起 HTTP 下载凭证（请到浏览器右上角查看下载文件）。'), false, pd.downloadUrl);
                            // 触发真实浏览器 HTTP 下载（由浏览器原生下载栏展示）
                            const a = document.createElement('a');
                            a.href = pd.downloadUrl;
                            a.download = '';
                            a.style.display = 'none';
                            document.body.appendChild(a);
                            a.click();
                            setTimeout(() => a.remove(), 1000);
                            if (btn) btn.disabled = false;
                            return;
                        }
                        if (pd.status === 'denied' || pd.status === 'expired') {
                            setCredGenStatus(pd.error || t('credGen.denied', '凭证生成未通过。'), true);
                            if (btn) btn.disabled = false;
                            return;
                        }
                    } catch (e) { /* 网络瞬断继续轮询 */ }
                    setTimeout(poll, 1000);
                };
                setTimeout(poll, 900);
            } catch (e) {
                setCredGenStatus(t('credGen.fail', '申请失败：') + ((e && e.message) || e), true);
                if (btn) btn.disabled = false;
            }
        }

        /* 规则更新：在线用户不再接收任何异地登录 Yes/No 实时弹窗；凭证与账户（密钥+UID）登录均由新登录方自行验证后直接进入。 */
