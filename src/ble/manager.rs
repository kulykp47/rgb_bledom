use std::collections::HashMap;
use std::pin::Pin;
use std::time::{Duration, Instant};

use btleplug::api::{
    Central, CentralEvent, CentralState, CharPropFlags, Characteristic, Manager as _,
    Peripheral as _, ScanFilter, WriteType,
};
use btleplug::platform::{Adapter, Manager, Peripheral};
use futures::stream::{Stream, StreamExt};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use crate::ble::queue::WriteScheduler;
use crate::ble::{
    AdapterStatus, BleCommand, BleEvent, BleSnapshot, DiscoveredDevice, sort_discovered_devices,
};
use crate::protocols::{
    DiscoveredChar, DiscoveredService, ProtocolProfile, detect_protocol_from_services,
    is_led_controller_name,
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(12);
const DISCOVER_TIMEOUT: Duration = Duration::from_secs(12);
const AUTO_RECONNECT_DELAY: Duration = Duration::from_millis(1500);
const SCAN_REFRESH_INTERVAL: Duration = Duration::from_millis(550);
const HEALTH_CHECK_INTERVAL: Duration = Duration::from_secs(3);

struct ActiveWriter {
    packet_tx: mpsc::Sender<Vec<u8>>,
    task: JoinHandle<()>,
}

impl ActiveWriter {
    fn spawn(
        peripheral: Peripheral,
        characteristic: Characteristic,
        write_done_tx: mpsc::UnboundedSender<()>,
    ) -> Self {
        let (packet_tx, mut packet_rx) = mpsc::channel::<Vec<u8>>(1);
        let task = tokio::spawn(async move {
            let supports_wnr = characteristic
                .properties
                .contains(CharPropFlags::WRITE_WITHOUT_RESPONSE);
            let supports_write = characteristic.properties.contains(CharPropFlags::WRITE);
            let mut prefer_without_response = supports_wnr;

            while let Some(bytes) = packet_rx.recv().await {
                if prefer_without_response {
                    if peripheral
                        .write(&characteristic, &bytes, WriteType::WithoutResponse)
                        .await
                        .is_err()
                        && supports_write
                    {
                        // Automatic fallback from WithoutResponse to WithResponse
                        prefer_without_response = false;
                        let _ = peripheral
                            .write(&characteristic, &bytes, WriteType::WithResponse)
                            .await;
                    }
                } else {
                    let _ = peripheral
                        .write(&characteristic, &bytes, WriteType::WithResponse)
                        .await;
                }
                let _ = write_done_tx.send(());
            }
        });

        Self { packet_tx, task }
    }

    fn stop(self) {
        self.task.abort();
    }
}

struct WorkerState {
    manager: Option<Manager>,
    adapter: Option<Adapter>,
    adapter_status: AdapterStatus,
    known_peripherals: HashMap<String, Peripheral>,

    device: Option<Peripheral>,
    device_id: Option<String>,
    device_name: String,
    active_char: Option<Characteristic>,
    detected_profile: Option<ProtocolProfile>,

    is_connected: bool,
    is_connecting: bool,
    is_scanning: bool,
    intentional_disconnect: bool,
    auto_reconnect: bool,
    reconnecting: bool,
    auto_reconnect_deadline: Option<Instant>,

    scheduler: WriteScheduler,
    writer: Option<ActiveWriter>,
    write_in_flight: bool,
    write_done_tx: mpsc::UnboundedSender<()>,
    event_tx: mpsc::UnboundedSender<BleEvent>,
}

impl WorkerState {
    fn new(
        auto_reconnect: bool,
        write_done_tx: mpsc::UnboundedSender<()>,
        event_tx: mpsc::UnboundedSender<BleEvent>,
    ) -> Self {
        Self {
            manager: None,
            adapter: None,
            adapter_status: AdapterStatus::Unavailable,
            known_peripherals: HashMap::new(),
            device: None,
            device_id: None,
            device_name: String::new(),
            active_char: None,
            detected_profile: None,
            is_connected: false,
            is_connecting: false,
            is_scanning: false,
            intentional_disconnect: false,
            auto_reconnect,
            reconnecting: false,
            auto_reconnect_deadline: None,
            scheduler: WriteScheduler::default(),
            writer: None,
            write_in_flight: false,
            write_done_tx,
            event_tx,
        }
    }

    fn snapshot(&self) -> BleSnapshot {
        let active_profile = self
            .detected_profile
            .map(ProtocolProfile::active_or_default)
            .unwrap_or(ProtocolProfile::Triones);
        BleSnapshot {
            is_connected: self.is_connected,
            is_connecting: self.is_connecting,
            device_name: self.device_name.clone(),
            device_id: self.device_id.clone(),
            detected_profile: self.detected_profile,
            active_profile,
            is_unsupported_device: self.is_connected && self.active_char.is_none(),
            can_quick_reconnect: self.device.is_some() && !self.is_connected,
        }
    }

    fn emit(&self, ev: BleEvent) {
        let _ = self.event_tx.send(ev);
    }

    fn emit_state(&self) {
        self.emit(BleEvent::StateChanged(self.snapshot()));
    }

    fn clear_writer_and_queue(&mut self) {
        self.scheduler.clear();
        self.write_in_flight = false;
        if let Some(writer) = self.writer.take() {
            writer.stop();
        }
    }

    fn pump_writer(&mut self) {
        if !self.is_connected || self.write_in_flight {
            return;
        }
        let Some(writer) = self.writer.as_ref() else {
            return;
        };
        if let Some(bytes) = self.scheduler.pop_next(Instant::now()) {
            match writer.packet_tx.try_send(bytes) {
                Ok(()) => {
                    self.write_in_flight = true;
                }
                Err(mpsc::error::TrySendError::Full(returned)) => {
                    self.scheduler.enqueue_immediate(returned, false);
                }
                Err(mpsc::error::TrySendError::Closed(_)) => {
                    self.writer = None;
                }
            }
        }
    }

    async fn init_adapter(
        &mut self,
    ) -> Option<Pin<Box<dyn Stream<Item = CentralEvent> + Send>>> {
        if self.manager.is_none() {
            match Manager::new().await {
                Ok(m) => self.manager = Some(m),
                Err(_) => {
                    self.set_adapter_status(AdapterStatus::Unavailable);
                    return None;
                }
            }
        }

        let adapters = match self.manager.as_ref().unwrap().adapters().await {
            Ok(list) => list,
            Err(_) => {
                self.set_adapter_status(AdapterStatus::Unavailable);
                return None;
            }
        };

        let Some(adapter) = adapters.into_iter().next() else {
            self.adapter = None;
            self.set_adapter_status(AdapterStatus::Unavailable);
            return None;
        };

        let status = match adapter.adapter_state().await {
            Ok(CentralState::PoweredOff) => AdapterStatus::PoweredOff,
            Ok(CentralState::PoweredOn) | Ok(CentralState::Unknown) => AdapterStatus::Ready,
            Err(_) => AdapterStatus::Unavailable,
        };
        self.adapter = Some(adapter.clone());
        self.set_adapter_status(status);
        adapter.events().await.ok()
    }

    fn set_adapter_status(&mut self, status: AdapterStatus) {
        if self.adapter_status != status {
            self.adapter_status = status;
            self.emit(BleEvent::AdapterStatusChanged(status));
        }
    }

    async fn refresh_scan_devices(&mut self) {
        let Some(adapter) = self.adapter.as_ref() else {
            return;
        };
        let Ok(peripherals) = adapter.peripherals().await else {
            return;
        };

        let mut list = Vec::with_capacity(peripherals.len());
        for p in peripherals {
            let id_str = p.id().to_string();
            let props = p.properties().await.ok().flatten();
            let raw_name = props
                .as_ref()
                .and_then(|pr| pr.local_name.clone())
                .unwrap_or_default();
            let address = props
                .as_ref()
                .map(|pr| pr.address.to_string())
                .filter(|addr| addr != "00:00:00:00:00:00")
                .unwrap_or_else(|| id_str.clone());
            let rssi = props.as_ref().and_then(|pr| pr.rssi);
            let is_led = is_led_controller_name(&raw_name);

            self.known_peripherals.insert(id_str.clone(), p);
            list.push(DiscoveredDevice {
                id: id_str,
                name: raw_name,
                address,
                is_led,
                rssi,
            });
        }

        sort_discovered_devices(&mut list);
        self.emit(BleEvent::DevicesUpdated(list));
    }

    async fn start_scan(&mut self) {
        if self.adapter.is_none() {
            let _ = self.init_adapter().await;
        }
        let Some(adapter) = self.adapter.as_ref() else {
            self.emit(BleEvent::AdapterStatusChanged(self.adapter_status));
            return;
        };

        if let Ok(CentralState::PoweredOff) = adapter.adapter_state().await {
            self.set_adapter_status(AdapterStatus::PoweredOff);
            return;
        }

        match adapter.start_scan(ScanFilter::default()).await {
            Ok(()) => {
                self.set_adapter_status(AdapterStatus::Ready);
                self.is_scanning = true;
                self.refresh_scan_devices().await;
            }
            Err(_) => {
                self.is_scanning = false;
                if let Ok(CentralState::PoweredOff) = adapter.adapter_state().await {
                    self.set_adapter_status(AdapterStatus::PoweredOff);
                }
            }
        }
    }

    async fn stop_scan(&mut self) {
        if !self.is_scanning {
            return;
        }
        self.is_scanning = false;
        if let Some(adapter) = self.adapter.as_ref() {
            let _ = adapter.stop_scan().await;
        }
    }

    async fn connect_by_id(&mut self, target_id: String) {
        self.stop_scan().await;
        self.auto_reconnect_deadline = None;

        let peripheral = if let Some(p) = self.known_peripherals.get(&target_id) {
            p.clone()
        } else {
            self.emit(BleEvent::ConnectError("Device not found".into()));
            return;
        };

        // Disconnect previous different peripheral cleanly
        if let Some(prev) = self.device.clone()
            && prev.id() != peripheral.id()
            && self.is_connected
        {
            self.intentional_disconnect = true;
            self.clear_writer_and_queue();
            let _ = prev.disconnect().await;
            self.is_connected = false;
        }

        let display_name = peripheral
            .properties()
            .await
            .ok()
            .flatten()
            .and_then(|pr| pr.local_name)
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| target_id.clone());

        self.device = Some(peripheral.clone());
        self.device_id = Some(target_id);
        self.device_name = display_name;

        if let Err(err) = self.connect_and_discover(&peripheral).await {
            self.emit(BleEvent::ConnectError(err));
        }
    }

    async fn reconnect(&mut self, is_auto: bool) {
        self.auto_reconnect_deadline = None;
        let Some(peripheral) = self.device.clone() else {
            if !is_auto {
                self.emit(BleEvent::ReconnectError("No previous device".into()));
            }
            return;
        };
        if self.is_connected || self.is_connecting {
            return;
        }

        self.reconnecting = is_auto;
        let result = self.connect_and_discover(&peripheral).await;
        self.reconnecting = false;

        if let Err(err) = result
            && !is_auto
        {
            self.emit(BleEvent::ReconnectError(err));
        }
    }

    async fn connect_and_discover(&mut self, peripheral: &Peripheral) -> Result<(), String> {
        self.intentional_disconnect = false;
        self.is_connecting = true;
        self.clear_writer_and_queue();
        self.emit_state();

        let connect_res = async {
            if !peripheral.is_connected().await.unwrap_or(false) {
                peripheral
                    .connect_with_timeout(CONNECT_TIMEOUT)
                    .await
                    .map_err(|e| e.to_string())?;
            }
            peripheral
                .discover_services_with_timeout(DISCOVER_TIMEOUT)
                .await
                .map_err(|e| e.to_string())?;
            Ok::<(), String>(())
        }
        .await;

        if let Err(err) = connect_res {
            self.is_connecting = false;
            self.is_connected = false;
            self.active_char = None;
            self.detected_profile = None;
            self.emit_state();
            return Err(err);
        }

        let btle_services = peripheral.services();
        let mut all_chars: Vec<Characteristic> = Vec::new();
        let mut discovered_services: Vec<DiscoveredService> =
            Vec::with_capacity(btle_services.len());

        for svc in &btle_services {
            let mut chars = Vec::with_capacity(svc.characteristics.len());
            for ch in &svc.characteristics {
                all_chars.push(ch.clone());
                chars.push(DiscoveredChar {
                    uuid: ch.uuid,
                    service_uuid: ch.service_uuid,
                    write: ch.properties.contains(CharPropFlags::WRITE),
                    write_without_response: ch
                        .properties
                        .contains(CharPropFlags::WRITE_WITHOUT_RESPONSE),
                });
            }
            discovered_services.push(DiscoveredService {
                uuid: svc.uuid,
                characteristics: chars,
            });
        }

        let detected = detect_protocol_from_services(&discovered_services);
        let chosen_char = detected.characteristic.and_then(|dc| {
            all_chars
                .into_iter()
                .find(|ch| ch.uuid == dc.uuid && ch.service_uuid == dc.service_uuid)
        });

        self.detected_profile = Some(detected.profile);
        self.active_char = chosen_char.clone();
        self.is_connecting = false;
        self.is_connected = true;

        if let Some(ch) = chosen_char {
            self.writer = Some(ActiveWriter::spawn(
                peripheral.clone(),
                ch,
                self.write_done_tx.clone(),
            ));
        }

        let snap = self.snapshot();
        self.emit(BleEvent::Connected(snap.clone()));
        self.emit(BleEvent::StateChanged(snap));
        Ok(())
    }

    async fn disconnect(&mut self) {
        self.auto_reconnect_deadline = None;
        self.clear_writer_and_queue();
        let was_connected = self.is_connected;
        let name = self.device_name.clone();

        if let Some(peripheral) = self.device.as_ref()
            && was_connected
        {
            self.intentional_disconnect = true;
            let _ = peripheral.disconnect().await;
        }

        self.is_connected = false;
        self.is_connecting = false;
        self.active_char = None;
        self.detected_profile = None;
        self.emit_state();

        if was_connected {
            self.intentional_disconnect = false;
            self.emit(BleEvent::Disconnected {
                unexpected: false,
                device_name: name,
                can_reconnect: self.device.is_some(),
            });
        }
    }

    fn handle_disconnected_event(&mut self) {
        if !self.is_connected {
            return;
        }
        let was_intentional = self.intentional_disconnect;
        self.intentional_disconnect = false;
        self.clear_writer_and_queue();
        self.is_connected = false;
        self.active_char = None;

        let name = self.device_name.clone();
        let can_reconnect = self.device.is_some();

        self.emit(BleEvent::Disconnected {
            unexpected: !was_intentional,
            device_name: name,
            can_reconnect,
        });
        self.emit_state();

        if !was_intentional && self.auto_reconnect && can_reconnect && !self.reconnecting {
            self.auto_reconnect_deadline = Some(Instant::now() + AUTO_RECONNECT_DELAY);
        }
    }
}

/// Runs the background BLE worker inside the Tokio runtime until [`BleCommand::Shutdown`].
pub async fn run_ble_worker(
    mut cmd_rx: mpsc::UnboundedReceiver<BleCommand>,
    event_tx: mpsc::UnboundedSender<BleEvent>,
    initial_auto_reconnect: bool,
) {
    let (write_done_tx, mut write_done_rx) = mpsc::unbounded_channel::<()>();
    let mut state = WorkerState::new(initial_auto_reconnect, write_done_tx, event_tx);

    let mut adapter_events = state.init_adapter().await;
    // Always report initial adapter status to UI
    state.emit(BleEvent::AdapterStatusChanged(state.adapter_status));

    let mut scan_ticker = tokio::time::interval(SCAN_REFRESH_INTERVAL);
    scan_ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    let mut health_ticker = tokio::time::interval(HEALTH_CHECK_INTERVAL);
    health_ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    loop {
        let trailing_sleep = async {
            if let Some(deadline) = state.scheduler.next_trailing_deadline() {
                tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)).await;
            } else {
                std::future::pending::<()>().await;
            }
        };

        let reconnect_sleep = async {
            if let Some(deadline) = state.auto_reconnect_deadline {
                tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)).await;
            } else {
                std::future::pending::<()>().await;
            }
        };

        let next_adapter_event = async {
            if let Some(stream) = adapter_events.as_mut() {
                stream.next().await
            } else {
                std::future::pending::<Option<CentralEvent>>().await
            }
        };

        tokio::select! {
            Some(cmd) = cmd_rx.recv() => {
                match cmd {
                    BleCommand::CheckAdapter => {
                        let new_stream = state.init_adapter().await;
                        if new_stream.is_some() {
                            adapter_events = new_stream;
                        }
                        state.emit(BleEvent::AdapterStatusChanged(state.adapter_status));
                    }
                    BleCommand::StartScan => {
                        if state.adapter.is_none() {
                            let new_stream = state.init_adapter().await;
                            if new_stream.is_some() {
                                adapter_events = new_stream;
                            }
                        }
                        state.start_scan().await;
                    }
                    BleCommand::StopScan => {
                        state.stop_scan().await;
                    }
                    BleCommand::ConnectDevice(id) => {
                        state.connect_by_id(id).await;
                    }
                    BleCommand::Reconnect => {
                        state.reconnect(false).await;
                    }
                    BleCommand::Disconnect => {
                        state.disconnect().await;
                    }
                    BleCommand::SetAutoReconnect(enabled) => {
                        state.auto_reconnect = enabled;
                        if !enabled {
                            state.auto_reconnect_deadline = None;
                        }
                    }
                    BleCommand::SendImmediate { bytes, cancel_pending } => {
                        if state.is_connected && state.active_char.is_some() {
                            state.scheduler.enqueue_immediate(bytes, cancel_pending);
                            state.pump_writer();
                        }
                    }
                    BleCommand::SendThrottled { bytes } => {
                        if state.is_connected && state.active_char.is_some() {
                            state.scheduler.enqueue_throttled(bytes, Instant::now());
                            state.pump_writer();
                        }
                    }
                    BleCommand::Shutdown => {
                        state.stop_scan().await;
                        state.disconnect().await;
                        break;
                    }
                }
            }

            Some(()) = write_done_rx.recv() => {
                state.write_in_flight = false;
                state.pump_writer();
            }

            () = trailing_sleep => {
                state.scheduler.flush_due_trailing(Instant::now());
                state.pump_writer();
            }

            () = reconnect_sleep => {
                state.reconnect(true).await;
            }

            Some(ev) = next_adapter_event => {
                match ev {
                    CentralEvent::StateUpdate(cs) => {
                        let status = match cs {
                            CentralState::PoweredOn => AdapterStatus::Ready,
                            CentralState::PoweredOff => AdapterStatus::PoweredOff,
                            CentralState::Unknown => AdapterStatus::Unavailable,
                        };
                        state.set_adapter_status(status);
                        if status != AdapterStatus::Ready && state.is_connected {
                            state.handle_disconnected_event();
                        }
                    }
                    CentralEvent::DeviceDisconnected(id) => {
                        if state.device.as_ref().is_some_and(|d| d.id() == id) {
                            state.handle_disconnected_event();
                        }
                    }
                    CentralEvent::DeviceDiscovered(_) | CentralEvent::DeviceUpdated(_) => {
                        // Refresh happens smoothly on scan_ticker to avoid flooding UI on dense BLE scans
                    }
                    _ => {}
                }
            }

            _ = scan_ticker.tick(), if state.is_scanning => {
                state.refresh_scan_devices().await;
            }

            _ = health_ticker.tick(), if state.is_connected => {
                if let Some(p) = state.device.as_ref()
                    && !p.is_connected().await.unwrap_or(false)
                {
                    state.handle_disconnected_event();
                }
            }
        }
    }
}
