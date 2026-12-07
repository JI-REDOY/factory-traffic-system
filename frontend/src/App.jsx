import { useState, useEffect, useCallback, useRef } from 'react';
import axios from 'axios';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  History,
  Layers,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Siren,
  Timer,
  WifiOff,
  Zap
} from 'lucide-react';
import './App.css';

const API_BASE = import.meta.env.VITE_API_BASE || 'http://localhost:3000/api';
const DIRECTIONS = ['NORTH', 'SOUTH', 'EAST', 'WEST'];
const VEHICLE_TYPES = ['TRUCK', 'FORKLIFT', 'EMPLOYEE_VEHICLE', 'EMERGENCY'];

function createEventMeta(prefix) {
  const ts = Date.now();
  const suffix = Math.random().toString(36).slice(2, 7);
  return { ts, id: `${prefix}-${ts}-${suffix}` };
}

function formatDetails(log) {
  let detailText = '-';
  if (log.details) {
    try {
      const parsed = JSON.parse(log.details);
      if (parsed.out_of_order) {
        detailText = `Out-of-order seq=${parsed.sequence_no} (last=${parsed.last_sequence_no}) [${parsed.vehicle_id}]`;
      } else if (parsed.vehicle_type) {
        detailText = `${parsed.vehicle_type} (${parsed.vehicle_id}) seq=${parsed.sequence_no}`;
      } else if (parsed.reason) {
        detailText = parsed.reason;
      } else if (parsed.target_direction) {
        detailText = `Target: ${parsed.target_direction}`;
      } else if (parsed.emergency_direction) {
        detailText = `Emergency Bay: ${parsed.emergency_direction}`;
      } else if (parsed.command) {
        detailText = `Cmd: ${parsed.command}`;
      } else if (parsed.name) {
        detailText = `Name: ${parsed.name}`;
      }
    } catch {
      detailText = String(log.details);
    }
  }
  if (log.from_state && log.to_state) {
    return `${log.from_state} → ${log.to_state}${detailText !== '-' ? ` (${detailText})` : ''}`;
  }
  if (log.to_state) {
    return `→ ${log.to_state}${detailText !== '-' ? ` (${detailText})` : ''}`;
  }
  return detailText;
}

function TrafficHead({ signal }) {
  return (
    <div className="traffic-housing" aria-label={`Signal ${signal}`}>
      <span className={`lamp red ${signal === 'RED' ? 'on' : ''}`} title="RED" />
      <span className={`lamp yellow ${signal === 'YELLOW' ? 'on' : ''}`} title="YELLOW" />
      <span className={`lamp green ${signal === 'GREEN' ? 'on' : ''}`} title="GREEN" />
    </div>
  );
}

function App() {
  const [junctionsSummary, setJunctionsSummary] = useState([]);
  const [currentJunction, setCurrentJunction] = useState('');
  const [junctionData, setJunctionData] = useState(null);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [nowTick, setNowTick] = useState(() => Date.now());

  // Audit filters (sent to backend)
  const [filterType, setFilterType] = useState('ALL');
  const [filterDirection, setFilterDirection] = useState('ALL');
  const [filterMode, setFilterMode] = useState('ALL');

  // Create Junction UI
  const [showCreateBar, setShowCreateBar] = useState(false);
  const [newJunctionId, setNewJunctionId] = useState('');
  const [newJunctionName, setNewJunctionName] = useState('');
  const [isCreating, setIsCreating] = useState(false);

  // Simulation controls
  const [selectedVehicleType, setSelectedVehicleType] = useState('TRUCK');
  const [manualDirection, setManualDirection] = useState('NORTH');
  const [holdManualAck, setHoldManualAck] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [stressResult, setStressResult] = useState(null);
  const [toasts, setToasts] = useState([]);

  const seqCounterRef = useRef(1);

  const pushToast = useCallback((message, kind = 'info') => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts(prev => [...prev.slice(-3), { id, message, kind }]);
    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id));
    }, 3500);
  }, []);

  const fetchAllData = useCallback(async (targetId) => {
    try {
      const listRes = await axios.get(`${API_BASE}/junctions`);
      const items = listRes.data.junctions || [];
      setJunctionsSummary(items);

      const activeId = targetId || (items[0]?.junction?.id ?? '');
      if (!activeId) {
        setError('No junctions configured in database.');
        setLoading(false);
        return;
      }
      if (!targetId) {
        setCurrentJunction(activeId);
      }

      const params = new URLSearchParams();
      if (filterType !== 'ALL') params.set('event_type', filterType);
      if (filterDirection !== 'ALL') params.set('direction', filterDirection);
      if (filterMode !== 'ALL') params.set('mode', filterMode);

      const [jRes, hRes] = await Promise.all([
        axios.get(`${API_BASE}/junctions/${activeId}`),
        axios.get(`${API_BASE}/junctions/${activeId}/history?${params.toString()}`)
      ]);

      setJunctionData(jRes.data);
      setHistory(hRes.data.logs || []);
      setError(null);
    } catch (err) {
      setError(err.response?.data?.error || 'Backend unreachable. Ensure Express server is running on port 3000.');
    } finally {
      setLoading(false);
    }
  }, [filterType, filterDirection, filterMode]);

  useEffect(() => {
    let active = true;
    const run = () => {
      if (active) {
        void fetchAllData(currentJunction);
      }
    };
    const initialTimer = setTimeout(run, 0);
    const poll = setInterval(run, 1000);
    return () => {
      active = false;
      clearTimeout(initialTimer);
      clearInterval(poll);
    };
  }, [currentJunction, fetchAllData]);

  // Smooth 1s clock for countdowns & wait times
  useEffect(() => {
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const handleCreateJunction = async (e) => {
    e.preventDefault();
    if (!newJunctionId.trim() || !newJunctionName.trim()) return;
    setIsCreating(true);
    try {
      const res = await axios.post(`${API_BASE}/junctions`, {
        id: newJunctionId.trim().toUpperCase(),
        name: newJunctionName.trim()
      });
      const createdId = res.data.junction_id;
      setNewJunctionId('');
      setNewJunctionName('');
      setShowCreateBar(false);
      setCurrentJunction(createdId);
      await fetchAllData(createdId);
      pushToast(`Created ${createdId}`, 'success');
    } catch (err) {
      pushToast(err.response?.data?.error || 'Failed to create junction', 'error');
    } finally {
      setIsCreating(false);
    }
  };

  const sendTelemetry = async (direction, eventType, vehicleType = selectedVehicleType) => {
    if (isSubmitting || !currentJunction) return;
    setIsSubmitting(true);
    const seq = seqCounterRef.current++;
    const { ts, id: eventId } = createEventMeta('ui');
    try {
      const res = await axios.post(`${API_BASE}/telemetry/events`, {
        event_id: eventId,
        junction_id: currentJunction,
        vehicle_id: `veh-${direction.toLowerCase()}-${seq}`,
        vehicle_type: vehicleType,
        direction,
        event_type: eventType,
        sequence_no: seq,
        timestamp: ts
      });
      await fetchAllData(currentJunction);
      const actionLabel = eventType === 'VEHICLE_ARRIVED' ? 'Arrived' : 'Cleared';
      pushToast(`${vehicleType} ${actionLabel} @ ${direction} (Queue: ${res.data.current_queue})`, 'success');
    } catch (err) {
      pushToast(err.response?.data?.error || 'Telemetry request failed', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const sendCommand = async (command, direction = null, holdAck = false) => {
    if (isSubmitting || !currentJunction) return;
    setIsSubmitting(true);
    try {
      const res = await axios.post(`${API_BASE}/junctions/${currentJunction}/commands`, {
        command,
        direction,
        hold_ack: holdAck
      });
      await fetchAllData(currentJunction);
      pushToast(res.data.message || `Command ${command} accepted`, 'success');
    } catch (err) {
      pushToast(err.response?.data?.error || 'Command rejected', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const sendControllerAck = async (status, delayMs = 0) => {
    if (isSubmitting || !currentJunction) return;
    setIsSubmitting(true);
    try {
      const res = await axios.post(`${API_BASE}/controller/ack`, {
        junction_id: currentJunction,
        status,
        delay_ms: delayMs > 0 ? delayMs : undefined
      });
      await fetchAllData(currentJunction);
      pushToast(res.data.message || `Controller ${status}`, status === 'NACKED' || status === 'OFFLINE' ? 'error' : 'success');
    } catch (err) {
      pushToast(err.response?.data?.error || 'Controller response failed', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const triggerDelayedAckDemo = async () => {
    if (isSubmitting || !currentJunction) return;
    setIsSubmitting(true);
    try {
      // Switch to Hold-ACK briefly or pass hold_ack so the command stays PENDING visibly
      await axios.post(`${API_BASE}/junctions/${currentJunction}/commands`, {
        command: 'MANUAL_GREEN_REQUEST',
        direction: manualDirection,
        hold_ack: true
      });
      await axios.post(`${API_BASE}/controller/ack`, {
        junction_id: currentJunction,
        status: 'ACKED',
        delay_ms: 2500
      });
      await fetchAllData(currentJunction);
      pushToast(`Manual ${manualDirection} queued; Delayed ACK scheduled in 2.5s`, 'info');
    } catch (err) {
      pushToast(err.response?.data?.error || 'Delayed ACK demo failed', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const runStressTest = async () => {
    if (isSubmitting || !currentJunction) return;
    setIsSubmitting(true);
    const { ts } = createEventMeta('stress');
    const baseSeq = seqCounterRef.current;
    seqCounterRef.current += 5;

    const requests = [
      {
        label: 'Truck Arrived NORTH',
        req: axios.post(`${API_BASE}/telemetry/events`, {
          event_id: `stress-${ts}-1`,
          junction_id: currentJunction,
          vehicle_id: `stress-truck-n-${ts}`,
          vehicle_type: 'TRUCK',
          direction: 'NORTH',
          event_type: 'VEHICLE_ARRIVED',
          sequence_no: baseSeq,
          timestamp: ts
        })
      },
      {
        label: 'Forklift Arrived EAST',
        req: axios.post(`${API_BASE}/telemetry/events`, {
          event_id: `stress-${ts}-2`,
          junction_id: currentJunction,
          vehicle_id: `stress-fork-e-${ts}`,
          vehicle_type: 'FORKLIFT',
          direction: 'EAST',
          event_type: 'VEHICLE_ARRIVED',
          sequence_no: baseSeq + 1,
          timestamp: ts
        })
      },
      {
        label: 'Emergency Arrived WEST',
        req: axios.post(`${API_BASE}/telemetry/events`, {
          event_id: `stress-${ts}-3`,
          junction_id: currentJunction,
          vehicle_id: `stress-emg-w-${ts}`,
          vehicle_type: 'EMERGENCY',
          direction: 'WEST',
          event_type: 'VEHICLE_ARRIVED',
          sequence_no: baseSeq + 2,
          timestamp: ts
        })
      },
      {
        label: 'Manual Override SOUTH (Arbitration)',
        req: axios.post(`${API_BASE}/junctions/${currentJunction}/commands`, {
          command: 'MANUAL_GREEN_REQUEST',
          direction: 'SOUTH'
        })
      },
      {
        label: 'Truck Cleared NORTH',
        req: axios.post(`${API_BASE}/telemetry/events`, {
          event_id: `stress-${ts}-5`,
          junction_id: currentJunction,
          vehicle_id: `stress-clr-n-${ts}`,
          vehicle_type: 'TRUCK',
          direction: 'NORTH',
          event_type: 'VEHICLE_CLEARED',
          sequence_no: baseSeq + 3,
          timestamp: ts
        })
      }
    ];

    const settled = await Promise.allSettled(requests.map(r => r.req));
    const summary = settled.map((res, idx) => ({
      label: requests[idx].label,
      ok: res.status === 'fulfilled',
      detail:
        res.status === 'fulfilled'
          ? res.value.data.status || res.value.data.message || 'OK'
          : res.reason?.response?.data?.error || 'Rejected'
    }));

    setStressResult({ timestamp: ts, summary });
    await fetchAllData(currentJunction);
    setIsSubmitting(false);
    pushToast('Concurrent Stress Test (5 simultaneous events) completed', 'info');
  };

  if (loading && !junctionData) {
    return (
      <div className="loading-screen">
        <Activity size={32} />
        <span>Connecting to Factory Interlock Engine...</span>
      </div>
    );
  }

  const junction = junctionData?.junction;
  const queues = junctionData?.queues || [];
  const pendingCommand = junctionData?.pending_command || null;

  const queueMap = {};
  queues.forEach(q => {
    queueMap[q.direction] = q;
  });

  const desiredSignals = junction?.desired_signals || { NORTH: 'RED', SOUTH: 'RED', EAST: 'RED', WEST: 'RED' };
  const actualSignals = junction?.actual_signals || { NORTH: 'RED', SOUTH: 'RED', EAST: 'RED', WEST: 'RED' };

  const statesDiverged =
    junction &&
    (junction.desired_state !== junction.actual_state || junction.desired_direction !== junction.actual_direction);

  const manualRemainingSec =
    junction?.mode === 'MANUAL' && junction?.manual_expires_at
      ? Math.max(0, Math.ceil((junction.manual_expires_at - nowTick) / 1000))
      : null;

  const pendingTimeoutSec =
    pendingCommand?.timeout_at
      ? Math.max(0, Math.ceil((pendingCommand.timeout_at - nowTick) / 1000))
      : null;

  return (
    <div className="dashboard">
      {/* Top Command Bar */}
      <header className="topbar">
        <div className="brand-block">
          <div className="brand-icon">
            <Cpu size={22} />
          </div>
          <div>
            <h1 className="brand-title">Factory Traffic &amp; Bay Interlock Console</h1>
            <div className="brand-sub">
              <span className={`live-dot ${error ? 'offline' : 'online'}`} />
              <span>{error ? 'Disconnected' : 'Live Sync (1s)'}</span>
              <span>•</span>
              <span className="mono">{junction?.name || currentJunction}</span>
            </div>
          </div>
        </div>

        <div className="topbar-controls">
          <div className="junction-tabs" role="tablist" aria-label="Junction Switcher">
            {junctionsSummary.map(item => {
              const j = item.junction;
              return (
                <button
                  key={j.id}
                  className={`junction-tab ${j.id === currentJunction ? 'active' : ''}`}
                  onClick={() => setCurrentJunction(j.id)}
                >
                  <span className={`mode-dot ${j.mode.toLowerCase()}`} />
                  {j.id}
                </button>
              );
            })}
          </div>

          <button onClick={() => setShowCreateBar(v => !v)}>
            <Plus size={15} />
            New Junction
          </button>
        </div>

        {junction && (
          <div className="status-badges">
            <span className={`badge mode-${junction.mode.toLowerCase()}`}>
              {junction.mode === 'EMERGENCY' ? <Siren size={13} /> : <Radio size={13} />}
              Mode: {junction.mode}
              {manualRemainingSec !== null ? ` (${manualRemainingSec}s)` : ''}
            </span>
            <span className={`badge controller-${junction.controller_status.toLowerCase()}`}>
              {junction.controller_status === 'ONLINE' ? <ShieldCheck size={13} /> : <WifiOff size={13} />}
              PLC: {junction.controller_status}
            </span>
          </div>
        )}
      </header>

      {/* Collapsible New Junction Form */}
      {showCreateBar && (
        <div className="create-bar">
          <div>
            <strong>Provision New Interlock Junction</strong>
            <div className="panel-sub">Dynamically initializes 4 bay queues and registers state machine timers</div>
          </div>
          <form onSubmit={handleCreateJunction}>
            <input
              type="text"
              placeholder="ID (e.g. JUNCTION_E)"
              value={newJunctionId}
              onChange={(e) => setNewJunctionId(e.target.value)}
              required
            />
            <input
              type="text"
              placeholder="Display Name (e.g. Cold Storage Bay E)"
              value={newJunctionName}
              onChange={(e) => setNewJunctionName(e.target.value)}
              required
            />
            <button type="submit" className="btn-primary" disabled={isCreating}>
              <Plus size={15} />
              {isCreating ? 'Creating...' : 'Create Junction'}
            </button>
          </form>
        </div>
      )}

      {/* Error / Fail-Safe Banners */}
      {error && (
        <div className="error-banner">
          <span><AlertTriangle size={16} style={{ verticalAlign: 'middle', marginRight: 8 }} />{error}</span>
          <button onClick={() => fetchAllData(currentJunction)}>
            <RefreshCw size={14} /> Retry
          </button>
        </div>
      )}

      {junction?.mode === 'DEGRADED' && (
        <div className="warning-banner">
          <div>
            <strong><ShieldAlert size={16} style={{ verticalAlign: 'middle', marginRight: 6 }} />FAIL-SAFE ACTIVE (DEGRADED MODE):</strong>
            {' '}PLC controller reported <strong>{junction.controller_status}</strong>. All bays locked to <strong>ALL_RED</strong> until hardware recovers.
          </div>
          <button className="btn-success" disabled={isSubmitting} onClick={() => sendControllerAck('ONLINE')}>
            <CheckCircle2 size={15} /> Recover PLC Online
          </button>
        </div>
      )}

      {junction && (
        <div className="main-grid">
          {/* Left: Live 4-Way Intersection */}
          <section className="panel">
            <div className="panel-header">
              <div>
                <h2 className="panel-title">
                  <Layers size={18} color="#38bdf8" />
                  Live Bay Interlock: {junction.id}
                </h2>
                <div className="panel-sub">
                  Desired vs. Actual Signals • Mandatory Clearance: GREEN → YELLOW (5s) → ALL_RED (2s) → GREEN
                </div>
              </div>
              <span className="panel-sub mono">
                Updated: {new Date(junction.updated_at).toLocaleTimeString()}
              </span>
            </div>

            <div className="intersection-canvas">
              {DIRECTIONS.map(dir => {
                const q = queueMap[dir] || { vehicle_count: 0, highest_priority: null, oldest_wait_since: null };
                const actualSig = actualSignals[dir] || 'RED';
                const desiredSig = desiredSignals[dir] || 'RED';
                const diverged = actualSig !== desiredSig;
                const waitSec =
                  q.vehicle_count > 0 && q.oldest_wait_since
                    ? Math.max(0, Math.floor((nowTick - q.oldest_wait_since) / 1000))
                    : 0;
                const prioClass = q.highest_priority ? `prio-${q.highest_priority.toLowerCase()}` : 'prio-none';

                return (
                  <div
                    key={dir}
                    className={`bay-card bay-${dir.toLowerCase()} ${
                      actualSig === 'GREEN' ? 'active-green' : actualSig === 'YELLOW' ? 'active-yellow' : ''
                    } ${q.highest_priority === 'EMERGENCY' ? 'has-emergency' : ''}`}
                  >
                    <div className="bay-header">
                      <span>{dir} BAY</span>
                      <span className="queue-pill mono">Q: {q.vehicle_count}</span>
                    </div>

                    <TrafficHead signal={actualSig} />

                    <div className="signal-compare mono">
                      <span className="sig-tag">ACT: {actualSig}</span>
                      <span className={`sig-tag ${diverged ? 'diverged' : ''}`}>DES: {desiredSig}</span>
                    </div>

                    <div className="bay-meta">
                      <span className={`priority-chip ${prioClass}`}>
                        {q.highest_priority || 'EMPTY'}
                      </span>
                      {q.vehicle_count > 0 && (
                        <span className="mono">
                          {waitSec}s {waitSec > 60 && <span className="starved-pill">(+50)</span>}
                        </span>
                      )}
                    </div>

                    <div className="bay-actions">
                      <button
                        disabled={isSubmitting}
                        onClick={() => sendTelemetry(dir, 'VEHICLE_ARRIVED')}
                        title={`Add ${selectedVehicleType} to ${dir}`}
                      >
                        + Arrive
                      </button>
                      <button
                        disabled={isSubmitting || q.vehicle_count === 0}
                        onClick={() => sendTelemetry(dir, 'VEHICLE_CLEARED')}
                        title={`Clear vehicle from ${dir}`}
                      >
                        - Clear
                      </button>
                    </div>
                  </div>
                );
              })}

              {/* Center Interlock Hub */}
              <div className={`center-hub ${statesDiverged ? 'diverged' : ''} ${junction.mode === 'DEGRADED' ? 'degraded' : ''}`}>
                <span className="hub-label">Actual Signal</span>
                <div className={`hub-state mono ${junction.actual_state.toLowerCase()}`}>
                  {junction.actual_state}
                  {junction.actual_direction ? ` (${junction.actual_direction})` : ''}
                </div>

                <div className="hub-divider" />

                <span className="hub-label">Desired Signal</span>
                <div className={`hub-state mono ${junction.desired_state.toLowerCase()}`}>
                  {junction.desired_state}
                  {junction.desired_direction ? ` (${junction.desired_direction})` : ''}
                </div>

                {statesDiverged && (
                  <span className="priority-chip prio-truck">
                    {pendingCommand ? 'AWAITING PLC ACK' : 'TRANSITIONING'}
                  </span>
                )}
              </div>
            </div>
          </section>

          {/* Right: Operator Controls & Simulation */}
          <section className="panel">
            <div className="panel-header">
              <div>
                <h2 className="panel-title">
                  <Zap size={18} color="#f59e0b" />
                  Operator Control &amp; Fault Simulation
                </h2>
                <div className="panel-sub">Inject telemetry, emergency preemption, manual overrides, or PLC faults</div>
              </div>
            </div>

            <div className="control-stack">
              {/* 1. Telemetry & Emergency */}
              <div className="control-card">
                <div className="control-card-title">
                  <span>1. Telemetry &amp; Emergency Preemption</span>
                  <select
                    aria-label="Vehicle Type"
                    value={selectedVehicleType}
                    onChange={(e) => setSelectedVehicleType(e.target.value)}
                  >
                    {VEHICLE_TYPES.map(v => (
                      <option key={v} value={v}>{v}</option>
                    ))}
                  </select>
                </div>
                <div className="row-wrap">
                  {DIRECTIONS.map(dir => (
                    <button
                      key={`emg-${dir}`}
                      className="btn-danger"
                      disabled={isSubmitting}
                      onClick={() => sendTelemetry(dir, 'VEHICLE_ARRIVED', 'EMERGENCY')}
                    >
                      <Siren size={14} /> Emergency {dir}
                    </button>
                  ))}
                </div>
              </div>

              {/* 2. Manual Override */}
              <div className="control-card">
                <div className="control-card-title">
                  <span>2. Manual Override Arbitration</span>
                  {manualRemainingSec !== null && (
                    <span className="mono" style={{ color: '#fcd34d' }}>
                      Expires in {manualRemainingSec}s
                    </span>
                  )}
                </div>
                <div className="row-wrap">
                  <select
                    aria-label="Manual Green Direction"
                    value={manualDirection}
                    onChange={(e) => setManualDirection(e.target.value)}
                  >
                    {DIRECTIONS.map(d => (
                      <option key={d} value={d}>{d}</option>
                    ))}
                  </select>
                  <button
                    className="btn-amber"
                    disabled={isSubmitting || junction.mode === 'EMERGENCY' || junction.mode === 'DEGRADED'}
                    onClick={() => sendCommand('MANUAL_GREEN_REQUEST', manualDirection, holdManualAck)}
                  >
                    Manual Green {manualDirection}
                  </button>
                  <button
                    disabled={isSubmitting || junction.mode === 'AUTOMATIC' || junction.mode === 'DEGRADED' || junction.mode === 'EMERGENCY'}
                    onClick={() => sendCommand('RETURN_TO_AUTOMATIC')}
                  >
                    <RotateCcw size={14} /> Return to Auto
                  </button>
                </div>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: 10, fontSize: '0.78rem', color: '#94a3b8', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={holdManualAck}
                    onChange={(e) => setHoldManualAck(e.target.checked)}
                  />
                  Hold PLC ACK on Manual Request (to test manual ACK / timeout)
                </label>
              </div>

              {/* 3. PLC Controller Simulation */}
              <div className="control-card">
                <div className="control-card-title">
                  <span>3. PLC Controller Handshake</span>
                </div>

                {pendingCommand && (
                  <div className="pending-box mono">
                    <span>
                      PENDING CMD #{pendingCommand.id}: {pendingCommand.target_state}
                      {pendingCommand.target_direction ? ` (${pendingCommand.target_direction})` : ''}
                    </span>
                    <span>Timeout: {pendingTimeoutSec}s</span>
                  </div>
                )}

                <div className="row-wrap">
                  <button
                    className="btn-success"
                    disabled={!pendingCommand || isSubmitting}
                    onClick={() => sendControllerAck('ACKED')}
                  >
                    <CheckCircle2 size={14} /> Send ACK
                  </button>
                  <button
                    className="btn-primary"
                    disabled={isSubmitting || junction.mode === 'DEGRADED' || junction.mode === 'EMERGENCY'}
                    onClick={triggerDelayedAckDemo}
                    title="Requests Manual Green (held PENDING) and schedules ACK after 2.5s"
                  >
                    <Timer size={14} /> Delayed ACK (2.5s)
                  </button>
                  <button
                    className="btn-danger"
                    disabled={isSubmitting}
                    onClick={() => sendControllerAck('NACKED')}
                  >
                    Simulate NACK
                  </button>
                  <button
                    className="btn-danger"
                    disabled={isSubmitting}
                    onClick={() => sendControllerAck('OFFLINE')}
                  >
                    Simulate OFFLINE
                  </button>
                  {junction.controller_status !== 'ONLINE' && (
                    <button
                      className="btn-success"
                      disabled={isSubmitting}
                      onClick={() => sendControllerAck('ONLINE')}
                    >
                      Recover ONLINE
                    </button>
                  )}
                </div>
              </div>

              {/* 4. Concurrent Stress Test */}
              <div className="control-card">
                <div className="control-card-title">
                  <span>4. Concurrency &amp; Race-Condition Verification</span>
                </div>
                <button
                  className="btn-purple"
                  style={{ width: '100%' }}
                  disabled={isSubmitting}
                  onClick={runStressTest}
                >
                  <Play size={15} />
                  Run Concurrent Stress Test (5 Parallel Events)
                </button>

                {stressResult && (
                  <div className="stress-summary mono">
                    <div style={{ marginBottom: 6, color: '#c4b5fd', fontWeight: 700 }}>
                      Last Burst ({new Date(stressResult.timestamp).toLocaleTimeString()}):
                    </div>
                    {stressResult.summary.map((item, i) => (
                      <div key={i}>
                        {item.ok ? '✅' : '🛡️'} {item.label} → {item.detail}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </section>
        </div>
      )}

      {/* Filterable Audit Log */}
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">
              <History size={18} color="#a855f7" />
              Immutable Audit &amp; Telemetry Log ({history.length})
            </h2>
            <div className="panel-sub">Server-side filtered history across arrivals, clearances, transitions, overrides, and fail-safes</div>
          </div>
          <div className="row-wrap">
            <select value={filterType} onChange={(e) => setFilterType(e.target.value)} aria-label="Filter Event Type">
              <option value="ALL">All Event Types</option>
              <option value="VEHICLE_ARRIVED">VEHICLE_ARRIVED</option>
              <option value="VEHICLE_CLEARED">VEHICLE_CLEARED</option>
              <option value="STATE_TRANSITION">STATE_TRANSITION</option>
              <option value="EMERGENCY_PREEMPTION">EMERGENCY_PREEMPTION</option>
              <option value="EMERGENCY_CLEARED">EMERGENCY_CLEARED</option>
              <option value="MANUAL_OVERRIDE">MANUAL_OVERRIDE</option>
              <option value="MANUAL_EXPIRED">MANUAL_EXPIRED</option>
              <option value="MODE_CHANGE">MODE_CHANGE</option>
              <option value="FAIL_SAFE_TRIGGER">FAIL_SAFE_TRIGGER</option>
              <option value="CONTROLLER_RECOVERED">CONTROLLER_RECOVERED</option>
            </select>

            <select value={filterDirection} onChange={(e) => setFilterDirection(e.target.value)} aria-label="Filter Direction">
              <option value="ALL">All Directions</option>
              {DIRECTIONS.map(d => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>

            <select value={filterMode} onChange={(e) => setFilterMode(e.target.value)} aria-label="Filter Mode">
              <option value="ALL">All Modes</option>
              <option value="AUTOMATIC">AUTOMATIC</option>
              <option value="MANUAL">MANUAL</option>
              <option value="EMERGENCY">EMERGENCY</option>
              <option value="DEGRADED">DEGRADED</option>
            </select>
          </div>
        </div>

        <div className="table-wrap">
          <table className="audit-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Event Type</th>
                <th>Direction</th>
                <th>Mode</th>
                <th>State / Details</th>
              </tr>
            </thead>
            <tbody>
              {history.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', color: '#64748b', padding: 24 }}>
                    No audit records match the active filters.
                  </td>
                </tr>
              ) : (
                history.map(log => (
                  <tr key={log.id}>
                    <td className="mono">{new Date(log.created_at).toLocaleTimeString()}</td>
                    <td>
                      <span className={`log-badge ${log.event_type.toLowerCase()}`}>
                        {log.event_type}
                      </span>
                    </td>
                    <td className="mono">{log.direction || '-'}</td>
                    <td className="mono">{log.mode || '-'}</td>
                    <td>{formatDetails(log)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Non-blocking Toasts */}
      <div className="toast-stack" aria-live="polite">
        {toasts.map(t => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.message}
          </div>
        ))}
      </div>
    </div>
  );
}

export default App;
