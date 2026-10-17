import { useRef, useEffect } from 'react';
import { useVideoCall } from '../../context/VideoCallContext';
import { useAuth } from '../../context/AuthContext';
import './VideoCallModal.css';

// ── Video element that auto-attaches a MediaStream ────────────────────────────
const VideoEl = ({ stream, muted = false, className = '', label = '' }) => {
    const ref = useRef(null);

    useEffect(() => {
        if (ref.current && stream) {
            ref.current.srcObject = stream;
        }
    }, [stream]);

    return (
        <video
            ref={ref}
            className={className}
            autoPlay
            playsInline
            muted={muted}
            aria-label={label}
        />
    );
};

// ── Icon button ───────────────────────────────────────────────────────────────
const CtrlBtn = ({ icon, label, onClick, variant = '', disabled = false, title = '' }) => (
    <button
        className={`vc-ctrl-btn ${variant}`}
        onClick={onClick}
        disabled={disabled}
        title={title || label}
        aria-label={label}
    >
        <span className="vc-ctrl-icon" aria-hidden="true">{icon}</span>
        <span className="vc-ctrl-label">{label}</span>
    </button>
);

// ── Main modal ────────────────────────────────────────────────────────────────
const VideoCallModal = () => {
    const {
        callStatus,
        myStream, remoteStream, screenStream, remoteScreenStream,
        isCameraOn, isMicOn, isScreenSharing,
        isRecording, isBeingRecorded,
        remoteUserName,
        errorMessage, clearError,
        answerCall, rejectCall, endCall,
        toggleCamera, toggleMic, toggleScreenShare,
        startRecording, stopRecording,
    } = useVideoCall();

    const { user } = useAuth();
    const isAlumni = user?.role === 'alumni';

    const errorToast = errorMessage ? (
        <div
            className="toast toast-error"
            style={{
                position: 'fixed',
                bottom: '24px',
                right: '24px',
                zIndex: 99999,
                backgroundColor: 'var(--clr-surface, #1e293b)',
                color: 'var(--clr-text, #fff)',
                boxShadow: '0 10px 25px rgba(0,0,0,0.5)',
                borderRadius: '8px',
                padding: '12px 18px',
                display: 'flex',
                alignItems: 'center',
                gap: '12px',
                maxWidth: '400px',
                borderLeft: '4px solid var(--clr-danger, #ef4444)'
            }}
            role="alert"
        >
            <span>⚠️</span>
            <span style={{ fontSize: '0.9rem', flex: 1 }}>{errorMessage}</span>
            <button
                onClick={clearError}
                style={{
                    background: 'none',
                    border: 'none',
                    color: '#94a3b8',
                    cursor: 'pointer',
                    fontSize: '1.1rem',
                    padding: 0,
                    lineHeight: 1
                }}
                aria-label="Dismiss error"
            >
                ✕
            </button>
        </div>
    ) : null;

    // ── Incoming call panel ───────────────────────────────────────────────────
    if (callStatus === 'incoming') {
        return (
            <>
                {errorToast}
                <div className="vc-backdrop" role="dialog" aria-modal="true" aria-label="Incoming video call">
                    <div className="vc-panel">
                        <div className="vc-panel-ring-icon">📹</div>
                        <p className="vc-panel-sub">Incoming Video Call</p>
                        <h2 className="vc-panel-title">{remoteUserName}</h2>
                        <div className="vc-panel-actions">
                            <button
                                id="vc-accept-btn"
                                className="vc-accept-btn"
                                onClick={answerCall}
                                aria-label="Accept call"
                            >
                                <span>📞</span> Accept
                            </button>
                            <button
                                id="vc-reject-btn"
                                className="vc-reject-btn"
                                onClick={rejectCall}
                                aria-label="Decline call"
                            >
                                <span>✕</span> Decline
                            </button>
                        </div>
                    </div>
                </div>
            </>
        );
    }

    // ── Calling (waiting for answer) panel ────────────────────────────────────
    if (callStatus === 'calling') {
        return (
            <>
                {errorToast}
                <div className="vc-backdrop" role="dialog" aria-modal="true" aria-label="Outgoing video call">
                    <div className="vc-panel">
                        <div className="vc-panel-ring-icon vc-ring-pulse">📹</div>
                        <p className="vc-panel-sub">Calling</p>
                        <h2 className="vc-panel-title">{remoteUserName}</h2>
                        <div className="vc-calling-dots" aria-label="Waiting for answer">
                            <span className="vc-dot" />
                            <span className="vc-dot" />
                            <span className="vc-dot" />
                        </div>
                        <p className="vc-panel-hint">Waiting for them to answer…</p>
                        <button
                            id="vc-cancel-call-btn"
                            className="vc-reject-btn"
                            onClick={endCall}
                            style={{ marginTop: '1.5rem' }}
                        >
                            ✕ Cancel
                        </button>
                    </div>
                </div>
            </>
        );
    }

    // ── Active call ───────────────────────────────────────────────────────────
    if (callStatus === 'active') {
        return (
            <>
                {errorToast}
                <div className="vc-overlay" role="dialog" aria-modal="true" aria-label="Active video call">

                {/* ── Video stage ── */}
                <div className="vc-stage">

                    {/* Remote video (large) */}
                    {remoteScreenStream ? (
                        <VideoEl
                            stream={remoteScreenStream}
                            className="vc-remote-video"
                            label={`${remoteUserName}'s screen`}
                        />
                    ) : remoteStream ? (
                        <VideoEl
                            stream={remoteStream}
                            className="vc-remote-video"
                            label={`${remoteUserName}'s video`}
                        />
                    ) : (
                        <div className="vc-connecting">
                            <div className="vc-spinner" />
                            <span>Connecting…</span>
                        </div>
                    )}

                    {/* Remote name tag */}
                    <div className="vc-name-tag">
                        {remoteUserName}
                        {remoteScreenStream ? ' (Screen)' : ''}
                        {isBeingRecorded && (
                            <span className="vc-being-recorded-badge">🔴 Recording</span>
                        )}
                    </div>

                    {/* Alumni's active recording indicator */}
                    {isRecording && (
                        <div className="vc-rec-pill">
                            <span className="vc-rec-dot" />
                            REC
                        </div>
                    )}

                    {/* Remote face preview (when screen sharing) */}
                    {remoteScreenStream && remoteStream && (
                        <div className="vc-remote-preview">
                            <VideoEl
                                stream={remoteStream}
                                className="vc-remote-small-video"
                                label={`${remoteUserName}'s camera`}
                            />
                        </div>
                    )}

                    {/* Self preview (bottom-right) */}
                    <div className="vc-self-preview">
                        {(isScreenSharing ? screenStream : myStream) && isCameraOn ? (
                            <VideoEl
                                stream={isScreenSharing ? screenStream : myStream}
                                muted
                                className="vc-self-video"
                                label={isScreenSharing ? "Your screen" : "Your camera"}
                            />
                        ) : (
                            <div className="vc-self-cam-off">
                                <span>{isCameraOn ? '⏳' : '📵'}</span>
                            </div>
                        )}
                    </div>
                </div>

                {/* ── Controls bar ── */}
                <div className="vc-controls" role="toolbar" aria-label="Call controls">

                    {/* Microphone */}
                    <CtrlBtn
                        id="vc-mic-btn"
                        icon={isMicOn ? '🎤' : '🔇'}
                        label={isMicOn ? 'Mute' : 'Unmute'}
                        variant={!isMicOn ? 'vc-btn-off' : ''}
                        onClick={toggleMic}
                    />

                    {/* Camera */}
                    <CtrlBtn
                        id="vc-cam-btn"
                        icon={isCameraOn ? '📷' : '📵'}
                        label={isCameraOn ? 'Camera' : 'Cam Off'}
                        variant={!isCameraOn ? 'vc-btn-off' : ''}
                        onClick={toggleCamera}
                    />

                    {/* Screen share */}
                    <CtrlBtn
                        id="vc-share-btn"
                        icon="🖥️"
                        label={isScreenSharing ? 'Stop Share' : 'Share'}
                        variant={isScreenSharing ? 'vc-btn-active' : ''}
                        onClick={toggleScreenShare}
                    />

                    <div className="vc-ctrl-divider" aria-hidden="true" />

                    {/* Recording — alumni can click, student sees the button but disabled */}
                    {isAlumni ? (
                        <CtrlBtn
                            id="vc-record-btn"
                            icon={isRecording ? '⏹️' : '⏺️'}
                            label={isRecording ? 'Stop Rec' : 'Record'}
                            variant={isRecording ? 'vc-btn-recording' : ''}
                            onClick={isRecording ? stopRecording : startRecording}
                            title={isRecording ? 'Stop recording' : 'Record this session'}
                        />
                    ) : (
                        <CtrlBtn
                            id="vc-record-indicator"
                            icon="⏺️"
                            label={isBeingRecorded ? 'Recording' : 'Record'}
                            variant={isBeingRecorded ? 'vc-btn-recording' : ''}
                            disabled
                            title="Only the interviewer can control recording"
                        />
                    )}

                    <div className="vc-ctrl-divider" aria-hidden="true" />

                    {/* End call */}
                    <CtrlBtn
                        id="vc-end-btn"
                        icon="📵"
                        label="End Call"
                        variant="vc-btn-end"
                        onClick={endCall}
                    />
                </div>
            </div>
        </>
        );
    }

    return errorToast;
};

export default VideoCallModal;
