import React, { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, Loader2, RefreshCw, Trash2, Volume2, X } from 'lucide-react';
import {
  defaultBaseUrlFor,
  defaultModelFor,
  defaultVoiceIdFor,
  newEngine,
  PROVIDER_LABELS,
  PROVIDER_OPTIONS,
  TtsEngine,
  TtsProviderType,
  TtsVoice,
} from './types';
import { fetchProviderModels, fetchProviderVoices, synthesizeSpeech } from './providers';

interface Props {
  initialEngine: TtsEngine | null;
  initialProvider?: TtsProviderType;
  dark?: boolean;
  onSave: (engine: TtsEngine) => void;
  onDelete?: (id: string) => void;
  onClose: () => void;
}

const CLOUD_PROVIDER_OPTIONS = PROVIDER_OPTIONS.filter((o) => o.value !== 'system');

const HTTP_CUSTOM_PRESET = JSON.stringify(
  {
    url: 'https://your-tts-api.example.com/tts?text={{speakText}}&speed={{speakSpeed}}',
    header: '{"Authorization": "Bearer your-key"}',
    speed: 5,
  },
  null,
  2,
);

const POST_CUSTOM_PRESET = JSON.stringify(
  {
    url: 'https://your-tts-api.example.com/v1/audio/speech,{"method":"POST","headers":{"Content-Type":"application/json"},"body":"{\\"model\\":\\"tts-1\\",\\"input\\":\\"{{speakText}}\\",\\"voice\\":\\"alloy\\",\\"speed\\":{{speakSpeed}}}"}',
    speed: 5,
  },
  null,
  2,
);

/**
 * 单引擎新增/编辑弹窗（对齐安卓 EngineEditorDialog）。
 */
export const EngineManagerModal: React.FC<Props> = ({
  initialEngine,
  initialProvider = 'openai_speech',
  dark = false,
  onSave,
  onDelete,
  onClose,
}) => {
  const [draft, setDraft] = useState<TtsEngine>(() => {
    if (initialEngine) return { ...initialEngine };
    const p = initialProvider === 'system' ? 'openai_speech' : initialProvider;
    return newEngine(p);
  });
  const isExisting = !!initialEngine;
  const [showKey, setShowKey] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [okMsg, setOkMsg] = useState('');
  const [remoteVoices, setRemoteVoices] = useState<TtsVoice[]>([]);
  const [remoteModels, setRemoteModels] = useState<string[]>([]);
  const [loadingVoices, setLoadingVoices] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);
  const [openMenu, setOpenMenu] = useState<'voice' | 'model' | null>(null);
  const [menuFilter, setMenuFilter] = useState('');
  const [testing, setTesting] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onDocDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.eng-fetch-wrap')) setOpenMenu(null);
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [openMenu]);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    };
  }, []);

  const changeProvider = (provider: TtsProviderType) => {
    if (provider === 'system') return;
    const ne = newEngine(provider);
    setDraft((d) => ({ ...ne, id: d.id, createdAt: d.createdAt }));
    setRemoteVoices([]);
    setRemoteModels([]);
    setOpenMenu(null);
    setError('');
    setInfo('');
    setOkMsg('');
  };

  const validate = (): boolean => {
    if (!draft.name.trim()) {
      setError('请填写引擎名称');
      return false;
    }
    if (draft.provider === 'http_custom') {
      try {
        const raw = draft.baseUrl.trim();
        // 支持 Legado 直接粘贴纯 url 规则或 JSON 对象
        const j = raw.startsWith('{') ? JSON.parse(raw) : { url: raw };
        if (!j.url || typeof j.url !== 'string') throw new Error('缺少 url 字段');
      } catch (e: any) {
        setError('Legado 规则格式有误：' + e.message);
        return false;
      }
    }
    try {
      if (draft.optionsJson && draft.optionsJson.trim()) JSON.parse(draft.optionsJson);
    } catch (e: any) {
      setError('高级参数 JSON 格式有误：' + e.message);
      return false;
    }
    setError('');
    return true;
  };

  const persist = (): TtsEngine | null => {
    if (!validate()) return null;
    const cleaned: TtsEngine = { ...draft, name: draft.name.trim(), enabled: true, updatedAt: Date.now() };
    if (!cleaned.voiceId) cleaned.voiceId = defaultVoiceIdFor(cleaned);
    onSave(cleaned);
    setDraft(cleaned);
    return cleaned;
  };

  const handleSave = () => {
    if (persist()) onClose();
  };

  const handleFetchVoices = async () => {
    if (loadingVoices) return;
    if (openMenu === 'voice' && remoteVoices.length > 0) {
      setOpenMenu(null);
      return;
    }
    setLoadingVoices(true);
    setOpenMenu('voice');
    setMenuFilter('');
    setRemoteVoices([]);
    setError('');
    setInfo('');
    setOkMsg('');
    try {
      const list = await fetchProviderVoices(draft);
      setRemoteVoices(list);
      if (!list.length) setInfo('接口未返回可用音色列表，可直接在框内输入音色 ID');
      else setOkMsg(`已加载 ${list.length} 个音色，点击列表项填入`);
    } catch (e: any) {
      setOpenMenu(null);
      setError(e?.message || '获取音色失败');
    } finally {
      setLoadingVoices(false);
    }
  };

  const handleFetchModels = async () => {
    if (loadingModels) return;
    if (openMenu === 'model' && remoteModels.length > 0) {
      setOpenMenu(null);
      return;
    }
    setLoadingModels(true);
    setOpenMenu('model');
    setMenuFilter('');
    setRemoteModels([]);
    setError('');
    setInfo('');
    setOkMsg('');
    try {
      const list = await fetchProviderModels(draft);
      setRemoteModels(list);
      if (!list.length) setInfo('接口未返回模型列表，可直接在框内输入模型名称');
      else setOkMsg(`已获取 ${list.length} 个模型，点击列表项填入`);
    } catch (e: any) {
      setOpenMenu(null);
      setError(e?.message || '获取模型失败');
    } finally {
      setLoadingModels(false);
    }
  };

  const handleTest = async () => {
    const saved = persist();
    if (!saved) return;
    setTesting(true);
    setOkMsg('');
    setInfo('正在请求合成试听音频…');
    setError('');
    try {
      const sampleText = '你好，这里是墨阅语音朗读试听，愿你享受阅读的时光。';
      const voiceId = saved.voiceId || defaultVoiceIdFor(saved);
      const r = await synthesizeSpeech(
        { ...saved, voiceId },
        { text: sampleText, voiceId, speed: 1, pitch: 1 },
      );
      const url = URL.createObjectURL(r.blob);
      if (audioRef.current) audioRef.current.pause();
      const a = new Audio(url);
      audioRef.current = a;
      a.onended = () => URL.revokeObjectURL(url);
      await a.play();
      setInfo('');
      setOkMsg(`试听合成成功（${(r.blob.size / 1024).toFixed(1)} KB），正在播放`);
    } catch (e: any) {
      setInfo('');
      setError(e?.message || '试听失败');
    } finally {
      setTesting(false);
    }
  };

  const p = draft.provider;
  const needsSecret = p === 'aws_polly';
  const showRegion = p === 'azure_speech' || p === 'aws_polly';
  const showAppId = p === 'volcengine';
  const showModel = !['azure_speech', 'http_custom'].includes(p);
  const showOptions = p === 'fish_audio' || p === 'volcengine' || p === 'breeze_tts' || p === 'http_custom';

  return (
    <div className="modal-mask" style={{ zIndex: 140 }} onClick={onClose}>
      <div
        className={`engine-dialog ${dark ? 'dark-app' : ''}`}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={isExisting ? '编辑 TTS 引擎' : '添加 TTS 引擎'}
      >
        <div className="engine-dialog-head">
          <div className="engine-dialog-title">{isExisting ? '编辑 TTS 引擎' : '添加 TTS 引擎'}</div>
          <button className="engine-dialog-close" onClick={onClose} title="关闭" aria-label="关闭">
            <X size={19} />
          </button>
        </div>

        <div className="engine-dialog-body">
          <label className="eng-field">
            <span>服务商 / 接口类型</span>
            {isExisting ? (
              <input className="text-input" value={PROVIDER_LABELS[draft.provider] || draft.provider} disabled />
            ) : (
              <select
                className="text-input"
                value={draft.provider}
                onChange={(e) => changeProvider(e.target.value as TtsProviderType)}
              >
                {CLOUD_PROVIDER_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            )}
          </label>

          <label className="eng-field">
            <span>名称</span>
            <input
              className="text-input"
              value={draft.name}
              placeholder="给这个引擎起个名字"
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>

          {p === 'http_custom' ? (
            <div className="eng-field">
              <span>Legado 朗读规则（JSON 或 URL,{'{…}'} 格式）</span>
              <textarea
                className="text-input eng-textarea"
                rows={6}
                value={draft.baseUrl}
                onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
              />
              <div className="eng-inline-btns">
                <button
                  type="button"
                  className="btn-tonal-pill"
                  onClick={() => setDraft({ ...draft, baseUrl: HTTP_CUSTOM_PRESET })}
                >
                  GET 示例
                </button>
                <button
                  type="button"
                  className="btn-tonal-pill"
                  onClick={() => setDraft({ ...draft, baseUrl: POST_CUSTOM_PRESET })}
                >
                  POST JSON 示例
                </button>
              </div>
              <div className="eng-note">
                支持直接粘贴 Legado 导出规则。变量：{'{{speakText}}'}（URL 编码 / JSON 自动转义）、{'{{speakTextRaw}}'}
                （原文）、{'{{speakSpeed}}'}（语速倍率）、{'{{voiceId}}'}（下方音色 ID）。
              </div>
            </div>
          ) : (
            <label className="eng-field">
              <span>接口地址 Base URL（留空使用默认）</span>
              <input
                className="text-input"
                placeholder={defaultBaseUrlFor(draft.provider) || 'https://…'}
                value={draft.baseUrl}
                onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
              />
            </label>
          )}

          {p !== 'http_custom' && (
            <label className="eng-field">
              <span>{p === 'volcengine' ? 'Access Token' : p === 'aws_polly' ? 'Access Key ID' : 'API Key'}</span>
              <div className="eng-key-wrap">
                <input
                  className="text-input"
                  style={{ paddingRight: 42 }}
                  type={showKey ? 'text' : 'password'}
                  value={draft.apiKey}
                  onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                  autoComplete="off"
                />
                <button
                  type="button"
                  className="eng-key-eye"
                  onClick={() => setShowKey(!showKey)}
                  title={showKey ? '隐藏密钥' : '显示密钥'}
                >
                  {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </label>
          )}

          {needsSecret && (
            <label className="eng-field">
              <span>Secret Access Key</span>
              <input
                className="text-input"
                type={showKey ? 'text' : 'password'}
                value={draft.secretKey}
                onChange={(e) => setDraft({ ...draft, secretKey: e.target.value })}
                autoComplete="off"
              />
            </label>
          )}

          {(showRegion || showAppId || showModel) && (
            <div className="eng-grid-2">
              {showRegion && (
                <label className="eng-field">
                  <span>{p === 'azure_speech' ? '区域 Region' : 'AWS 区域'}</span>
                  <input
                    className="text-input"
                    value={draft.region}
                    placeholder={p === 'azure_speech' ? 'eastasia' : 'ap-northeast-1'}
                    onChange={(e) => setDraft({ ...draft, region: e.target.value })}
                  />
                </label>
              )}
              {showAppId && (
                <label className="eng-field">
                  <span>App ID</span>
                  <input
                    className="text-input"
                    value={draft.appId}
                    onChange={(e) => setDraft({ ...draft, appId: e.target.value })}
                  />
                </label>
              )}
              {showModel && (
                <div className="eng-field">
                  <span>{p === 'aws_polly' ? '引擎类型' : '模型 Model'}</span>
                  <div className="eng-fetch-wrap">
                    <input
                      className="text-input"
                      style={{ paddingRight: 38, flex: 1, minWidth: 0 }}
                      placeholder={defaultModelFor(draft.provider)}
                      value={draft.model}
                      onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                    />
                    <button
                      type="button"
                      className="eng-fetch-icon-btn"
                      onClick={(e) => { e.preventDefault(); void handleFetchModels(); }}
                      title="从接口获取模型列表"
                      aria-label="获取模型列表"
                      disabled={loadingModels}
                    >
                      <RefreshCw size={15} className={loadingModels ? 'spin-icon' : ''} />
                    </button>
                    {openMenu === 'model' && (
                      <div className="eng-fetch-menu" onMouseDown={(e) => e.stopPropagation()}>
                        {loadingModels ? (
                          <div className="eng-fetch-empty">
                            <Loader2 size={14} className="spin-icon" /> 正在获取模型…
                          </div>
                        ) : remoteModels.length === 0 ? (
                          <div className="eng-fetch-empty">未获取到模型</div>
                        ) : (
                          <>
                            {remoteModels.length > 10 && (
                              <input
                                className="eng-fetch-menu-filter"
                                placeholder="筛选模型…"
                                value={menuFilter}
                                onChange={(e) => setMenuFilter(e.target.value)}
                                onKeyDown={(e) => e.stopPropagation()}
                              />
                            )}
                            {remoteModels
                              .filter((m) => !menuFilter.trim() || m.toLowerCase().includes(menuFilter.trim().toLowerCase()))
                              .slice(0, 120)
                              .map((m) => (
                                <button
                                  key={m}
                                  type="button"
                                  className={`eng-fetch-menu-item ${draft.model === m ? 'active' : ''}`}
                                  onClick={() => {
                                    setDraft({ ...draft, model: m });
                                    setOpenMenu(null);
                                  }}
                                >
                                  {m}
                                </button>
                              ))}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
              <div className="eng-field">
                <span>音色 ID</span>
                <div className="eng-fetch-wrap">
                  <input
                    className="text-input"
                    style={{ paddingRight: p === 'http_custom' ? undefined : 38, flex: 1, minWidth: 0 }}
                    placeholder={defaultVoiceIdFor(draft) || '音色 ID（如 {{voiceId}}）'}
                    value={draft.voiceId}
                    onChange={(e) => setDraft({ ...draft, voiceId: e.target.value })}
                  />
                  {p !== 'http_custom' && (
                    <button
                      type="button"
                      className="eng-fetch-icon-btn"
                      onClick={(e) => { e.preventDefault(); void handleFetchVoices(); }}
                      title="从接口获取音色列表"
                      aria-label="获取音色列表"
                      disabled={loadingVoices}
                    >
                      <RefreshCw size={15} className={loadingVoices ? 'spin-icon' : ''} />
                    </button>
                  )}
                  {openMenu === 'voice' && p !== 'http_custom' && (
                    <div className="eng-fetch-menu" onMouseDown={(e) => e.stopPropagation()}>
                      {loadingVoices ? (
                        <div className="eng-fetch-empty">
                          <Loader2 size={14} className="spin-icon" /> 正在获取音色…
                        </div>
                      ) : remoteVoices.length === 0 ? (
                        <div className="eng-fetch-empty">未获取到音色</div>
                      ) : (
                        <>
                          {remoteVoices.length > 10 && (
                            <input
                              className="eng-fetch-menu-filter"
                              placeholder="筛选音色…"
                              value={menuFilter}
                              onChange={(e) => setMenuFilter(e.target.value)}
                              onKeyDown={(e) => e.stopPropagation()}
                            />
                          )}
                          {remoteVoices
                            .filter(
                              (v) =>
                                !menuFilter.trim() ||
                                v.displayName.toLowerCase().includes(menuFilter.trim().toLowerCase()) ||
                                v.id.toLowerCase().includes(menuFilter.trim().toLowerCase()),
                            )
                            .slice(0, 120)
                            .map((v, idx) => (
                              <button
                                key={`${v.id || 'v'}-${idx}`}
                                type="button"
                                className={`eng-fetch-menu-item ${draft.voiceId === v.id ? 'active' : ''}`}
                                onClick={() => {
                                  setDraft({ ...draft, voiceId: v.id });
                                  setOpenMenu(null);
                                }}
                              >
                                {v.displayName}
                                {v.displayName !== v.id && (
                                  <span style={{ opacity: 0.5, fontSize: 11, marginLeft: 6 }}>{v.id}</span>
                                )}
                              </button>
                            ))}
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {p === 'http_custom' && (
            <label className="eng-field">
              <span>音色 ID（填入规则中的 {'{{voiceId}}'}）</span>
              <input
                className="text-input"
                placeholder="例如 d-----_zh----_zh-e10"
                value={draft.voiceId}
                onChange={(e) => setDraft({ ...draft, voiceId: e.target.value })}
              />
            </label>
          )}

          {showOptions && (
            <label className="eng-field">
              <span>高级参数 JSON（可选）</span>
              <textarea
                className="text-input eng-textarea"
                rows={2}
                placeholder={
                  p === 'fish_audio'
                    ? '{"reference_id":"克隆音色ID","emotion":"情绪"}'
                    : p === 'volcengine'
                      ? '{"cluster":"volcano_tts"}'
                      : '{"custom_voices":[{"id":"音色ID","name":"名称"}]}'
                }
                value={draft.optionsJson}
                onChange={(e) => setDraft({ ...draft, optionsJson: e.target.value })}
              />
            </label>
          )}

          {error && <div className="eng-msg error">{error}</div>}
          {info && <div className="eng-msg info">{info}</div>}
          {okMsg && <div className="eng-msg ok">{okMsg}</div>}
        </div>

        <div className="engine-dialog-footer">
          {isExisting && onDelete && (
            <button
              type="button"
              className="btn-text danger"
              style={{ marginRight: 'auto' }}
              onClick={() => {
                onDelete(draft.id);
                onClose();
              }}
            >
              <Trash2 size={14} /> 删除
            </button>
          )}
          {!isExisting && <div style={{ flex: 1 }} />}
          <button type="button" className="btn-text" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn-tonal-pill" onClick={handleTest} disabled={testing}>
            {testing ? <Loader2 size={14} className="spin-icon" /> : <Volume2 size={14} />} 试听
          </button>
          <button type="button" className="btn-primary-pill" onClick={handleSave}>
            保存
          </button>
        </div>
      </div>
    </div>
  );
};
