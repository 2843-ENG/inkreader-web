import React, { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, Loader2, Pencil, Plus, Trash2, Volume2, X } from 'lucide-react';
import {
  defaultModelFor,
  defaultBaseUrlFor,
  defaultVoiceIdFor,
  newEngine,
  PROVIDER_LABELS,
  PROVIDER_OPTIONS,
  TtsEngine,
  TtsProviderType,
  TtsVoice,
} from './types';
import { fetchProviderVoices, staticVoicesFor, synthesizeSpeech } from './providers';

interface Props {
  engines: TtsEngine[];
  onSave: (engine: TtsEngine) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}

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

export const EngineManagerModal: React.FC<Props> = ({ engines, onSave, onDelete, onClose }) => {
  const [draft, setDraft] = useState<TtsEngine | null>(null);
  const [addProvider, setAddProvider] = useState<TtsProviderType>('openai_speech');
  const [showKey, setShowKey] = useState(false);
  const [savingMsg, setSavingMsg] = useState('');
  const [error, setError] = useState('');
  const [remoteVoices, setRemoteVoices] = useState<TtsVoice[]>([]);
  const [loadingVoices, setLoadingVoices] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testStatus, setTestStatus] = useState('');
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    };
  }, []);

  const openNew = (provider: TtsProviderType) => {
    if (provider === 'system') {
      setError('系统内置引擎已默认存在，无需添加（如需浏览器其他声音，请在朗读页直接切换系统音色）。');
      return;
    }
    const e = newEngine(provider);
    setDraft(e);
    setRemoteVoices(staticVoicesFor(provider));
    setError('');
    setTestStatus('');
    setSavingMsg('');
  };

  const openEdit = (engine: TtsEngine) => {
    setDraft({ ...engine });
    setRemoteVoices(staticVoicesFor(engine.provider));
    setError('');
    setTestStatus('');
    setSavingMsg('');
  };

  const handleSave = (): boolean => {
    if (!draft) return false;
    if (!draft.name.trim()) {
      setError('请填写引擎名称');
      return false;
    }
    if (draft.provider === 'http_custom') {
      try {
        const j = JSON.parse(draft.baseUrl || '{}');
        if (!j.url) throw new Error('缺少 url 字段');
      } catch (e: any) {
        setError('HTTP 配置 JSON 格式有误：' + e.message);
        return false;
      }
    }
    try {
      if (draft.optionsJson && draft.optionsJson.trim()) JSON.parse(draft.optionsJson);
    } catch (e: any) {
      setError('高级参数 optionsJson 不是合法 JSON：' + e.message);
      return false;
    }
    const cleaned: TtsEngine = { ...draft, name: draft.name.trim(), updatedAt: Date.now() };
    if (!cleaned.voiceId) cleaned.voiceId = defaultVoiceIdFor(cleaned);
    onSave(cleaned);
    setDraft(cleaned);
    setError('');
    setSavingMsg('已保存');
    setTimeout(() => setSavingMsg(''), 2000);
    return true;
  };

  const handleFetchVoices = async () => {
    if (!draft) return;
    setLoadingVoices(true);
    setError('');
    try {
      const list = await fetchProviderVoices(draft);
      setRemoteVoices(list);
      if (!list.length) setTestStatus('该引擎未返回远端音色列表（可使用预设或手动填写音色 ID）');
      else setTestStatus(`已获取 ${list.length} 个音色，点击下方音色可设为默认`);
    } finally {
      setLoadingVoices(false);
    }
  };

  const handleTest = async () => {
    if (!draft) return;
    const ok = handleSave();
    if (!ok) return;
    setTesting(true);
    setTestStatus('正在请求合成试听音频…');
    setError('');
    try {
      const sampleText = '你好，这里是墨阅语音朗读试听，愿你享受阅读的时光。';
      const voiceId = draft.voiceId || defaultVoiceIdFor(draft);
      const r = await synthesizeSpeech({ ...draft, voiceId }, { text: sampleText, voiceId, speed: 1, pitch: 1 });
      const url = URL.createObjectURL(r.blob);
      if (audioRef.current) audioRef.current.pause();
      const a = new Audio(url);
      audioRef.current = a;
      a.onended = () => URL.revokeObjectURL(url);
      await a.play();
      setTestStatus(`试听合成成功（${(r.blob.size / 1024).toFixed(1)} KB），正在播放`);
    } catch (e: any) {
      setTestStatus('');
      setError(e?.message || '试听失败');
    } finally {
      setTesting(false);
    }
  };

  const p = draft?.provider;
  const needsSecret = p === 'aws_polly';
  const showRegion = p === 'azure_speech' || p === 'aws_polly';
  const showAppId = p === 'volcengine';
  const showModel = !['azure_speech', 'http_custom'].includes(p || '');
  const showOptions = p === 'fish_audio' || p === 'volcengine' || p === 'breeze_tts' || p === 'http_custom';

  return (
    <div className="modal-mask" style={{ zIndex: 130 }} onClick={onClose}>
      <div className="modal tts-engine-modal" onClick={(e) => e.stopPropagation()}>
        <div className="tts-modal-header">
          <h3 style={{ margin: 0 }}>朗读引擎管理</h3>
          <button className="reader-icon-btn" onClick={onClose} title="关闭">
            <X size={20} />
          </button>
        </div>

        <div className="tts-engine-layout">
          {/* 左侧引擎列表 */}
          <div className="tts-engine-list">
            <div className="tts-add-row">
              <select
                className="tts-modal-select"
                value={addProvider}
                onChange={(e) => setAddProvider(e.target.value as TtsProviderType)}
              >
                {PROVIDER_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              <button className="btn btn-primary btn-sm" onClick={() => openNew(addProvider)} title="新增引擎">
                <Plus size={15} />
              </button>
            </div>

            <div className="tts-engine-items">
              {engines.length === 0 && (
                <div className="tts-empty-list">
                  还没有云端引擎
                  <br />
                  上方选择类型后点 + 添加
                  <br />
                  （也可直接使用浏览器系统语音）
                </div>
              )}
              {engines.map((e) => (
                <div
                  key={e.id}
                  className={`tts-engine-item ${draft?.id === e.id ? 'active' : ''}`}
                  onClick={() => openEdit(e)}
                >
                  <div className="tts-ei-text">
                    <div className="tts-ei-name">{e.name}</div>
                    <div className="tts-ei-sub">{PROVIDER_LABELS[e.provider]}</div>
                  </div>
                  <Pencil size={14} className="tts-ei-icon" />
                </div>
              ))}
            </div>
          </div>

          {/* 右侧编辑表单 */}
          <div className="tts-engine-form">
            {!draft ? (
              <div className="tts-form-placeholder">
                选择左侧引擎进行编辑，或点击「+」新建一个云端 TTS 引擎。
                <div className="tts-tip" style={{ marginTop: 16, textAlign: 'left' }}>
                  提示：音频由浏览器直连厂商接口。OpenAI、Gemini、阿里云百炼、自定义兼容服务通常可直接调用；少数未开放浏览器跨域（CORS）的接口可能需要在接口侧开启 CORS。
                </div>
              </div>
            ) : (
              <>
                <div className="tts-form-grid">
                  <label className="tts-field">
                    <span>引擎名称</span>
                    <input className="text-input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                  </label>
                  <label className="tts-field">
                    <span>提供商类型</span>
                    <input className="text-input" value={PROVIDER_LABELS[draft.provider]} disabled />
                  </label>
                </div>

                {p === 'http_custom' ? (
                  <label className="tts-field">
                    <span>Legado 在线朗读配置（JSON，存于接口地址栏）</span>
                    <textarea
                      className="text-input tts-textarea"
                      rows={5}
                      value={draft.baseUrl}
                      onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
                    />
                    <div className="tts-inline-actions">
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDraft({ ...draft, baseUrl: HTTP_CUSTOM_PRESET })}>
                        填入 GET 示例
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDraft({ ...draft, baseUrl: POST_CUSTOM_PRESET })}>
                        填入 POST 示例
                      </button>
                    </div>
                    <small className="tts-muted-note">
                      兼容 Legado 规则 JSON（含 url 后的 ,{"{method...}"} 写法）：{'{{speakText}}'}（URL 中自动编码，JSON body 中自动转义）、{'{{speakTextRaw}}'}（原文）、{'{{speakSpeed}}'}（语速倍率）、{'{{voiceId}}'}（上方音色 ID）。也可以直接用上方音色 ID 拼入规则（如 voice 设为 {'{{voiceId}}'}）。
                    </small>
                  </label>
                ) : (
                  <label className="tts-field">
                    <span>接口 Base URL（留空使用官方默认）</span>
                    <input
                      className="text-input"
                      placeholder={defaultBaseUrlFor(draft.provider) || '接口地址'}
                      value={draft.baseUrl}
                      onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
                    />
                  </label>
                )}

                {p !== 'http_custom' && (
                  <label className="tts-field">
                    <span>
                      {p === 'volcengine' ? 'Access Token' : p === 'aws_polly' ? 'Access Key ID' : 'API Key'}
                    </span>
                    <div className="key-input-wrap">
                      <input
                        className="text-input"
                        style={{ marginBottom: 0 }}
                        type={showKey ? 'text' : 'password'}
                        value={draft.apiKey}
                        onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                        autoComplete="off"
                      />
                      <button type="button" className="key-eye" onClick={() => setShowKey(!showKey)} title="显示/隐藏密钥">
                        {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                  </label>
                )}

                {needsSecret && (
                  <label className="tts-field">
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

                <div className="tts-form-grid">
                  {showRegion && (
                    <label className="tts-field">
                      <span>{p === 'azure_speech' ? 'Azure 区域（如 eastasia）' : 'AWS 区域（如 ap-northeast-1）'}</span>
                      <input className="text-input" value={draft.region} onChange={(e) => setDraft({ ...draft, region: e.target.value })} />
                    </label>
                  )}
                  {showAppId && (
                    <label className="tts-field">
                      <span>火山引擎 App ID</span>
                      <input className="text-input" value={draft.appId} onChange={(e) => setDraft({ ...draft, appId: e.target.value })} />
                    </label>
                  )}
                  {showModel && (
                    <label className="tts-field">
                      <span>{p === 'aws_polly' ? '引擎类型（standard / neural）' : '模型 Model'}</span>
                      <input
                        className="text-input"
                        placeholder={defaultModelFor(draft.provider)}
                        value={draft.model}
                        onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                      />
                    </label>
                  )}
                  <label className="tts-field">
                    <span>默认音色 ID</span>
                    <input
                      className="text-input"
                      placeholder="音色 ID"
                      value={draft.voiceId}
                      list="engine-draft-voices"
                      onChange={(e) => setDraft({ ...draft, voiceId: e.target.value })}
                    />
                    <datalist id="engine-draft-voices">
                      {remoteVoices.map((v) => (
                        <option key={v.id || '__d__'} value={v.id}>
                          {v.displayName}
                        </option>
                      ))}
                    </datalist>
                  </label>
                </div>

                {remoteVoices.length > 0 && (
                  <div className="tts-voice-chips">
                    {remoteVoices.slice(0, 24).map((v) => (
                      <button
                        key={v.id || '__chip__'}
                        type="button"
                        className={`voice-chip ${draft.voiceId === v.id ? 'active' : ''}`}
                        onClick={() => setDraft({ ...draft, voiceId: v.id })}
                        title={v.displayName}
                      >
                        {v.displayName}
                      </button>
                    ))}
                  </div>
                )}

                {showOptions && (
                  <label className="tts-field">
                    <span>高级参数 JSON（可选）</span>
                    <textarea
                      className="text-input tts-textarea"
                      rows={2}
                      placeholder={
                        p === 'fish_audio'
                          ? '{"reference_id":"可选克隆音色ID","emotion":"可选情绪"}'
                          : p === 'volcengine'
                            ? '{"cluster":"volcano_tts"}'
                            : '{"custom_voices":[{"id":"音色ID","name":"名称"}]}'
                      }
                      value={draft.optionsJson}
                      onChange={(e) => setDraft({ ...draft, optionsJson: e.target.value })}
                    />
                  </label>
                )}

                {error && <div className="tts-form-error">{error}</div>}
                {testStatus && (
                  <div className={testStatus.startsWith('正在') ? 'tts-form-info' : 'tts-form-ok'}>{testStatus}</div>
                )}

                <div className="tts-form-actions">
                  <button type="button" className="btn btn-primary btn-sm" onClick={handleSave}>
                    {savingMsg || '保存引擎'}
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={handleTest} disabled={testing}>
                    {testing ? <Loader2 size={14} className="spin-icon" /> : <Volume2 size={14} />} 保存并试听
                  </button>
                  {p !== 'http_custom' && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={handleFetchVoices} disabled={loadingVoices}>
                      {loadingVoices ? '获取中…' : '获取音色列表'}
                    </button>
                  )}
                  {engines.some((e) => e.id === draft.id) && (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      style={{ marginLeft: 'auto' }}
                      onClick={() => {
                        onDelete(draft.id);
                        setDraft(null);
                      }}
                    >
                      <Trash2 size={14} /> 删除
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
