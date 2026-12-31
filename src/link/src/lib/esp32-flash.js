// What an ESP32's flash holds after an upload, from the files arduino-cli exports: the program Nomo Sim
// loads (nomo-sim src/core/chips/esp32.js). nomo-sim has the same in server/esp32-flash.js.
//   esp32Program(dir, sketch, chip) -> text     chip 'esp32', 'esp32s3' or 'esp32c3'
const fs = require("fs");
const path = require("path");

const APP = 0x10000, PARTITIONS = 0x8000;
// Where the simulated Bluetooth radio meets the program: ESP-IDF's controller functions.
const RADIO = new Set(['esp_bt_controller_init', 'esp_bt_controller_enable', 'esp_bt_controller_disable', 'esp_bt_controller_deinit',
  'esp_bt_controller_get_status', 'esp_bt_controller_rom_mem_release', 'esp_bt_controller_mem_release', 'esp_bt_mem_release',
  'esp_vhci_host_register_callback', 'esp_vhci_host_check_send_available', 'esp_vhci_host_send_packet', 'esp_ble_tx_power_get',
  'esp_ble_tx_power_set', '_btdm_bss_start', '_btdm_bss_end', 'xTaskCreatePinnedToCore', 'vTaskDelay']);
// The radio library's own memory: ESP-IDF 5 calls it that, 4.4 `_btdm_bss_*`.
const NEW_NAME = { _btdm_bss_start: '_bt_controller_bss_start', _btdm_bss_end: '_bt_controller_bss_end' };

// "name address size" lines from an ELF file's symbol table, or '' when the program has no Bluetooth.
function radioSymbols(elf) {
  const table = elf.readUInt32LE(32), step = elf.readUInt16LE(46), count = elf.readUInt16LE(48);
  const section = (i) => { const at = table + i * step; return { type: elf.readUInt32LE(at + 4), at: elf.readUInt32LE(at + 16), size: elf.readUInt32LE(at + 20), link: elf.readUInt32LE(at + 24) }; };
  const lines = [];
  for (let i = 0; i < count; i++) {
    const symbols = section(i);
    if (symbols.type !== 2) continue; // SHT_SYMTAB
    const names = section(symbols.link).at;
    for (let at = symbols.at; at < symbols.at + symbols.size; at += 16) {
      const from = names + elf.readUInt32LE(at), name = elf.toString('latin1', from, elf.indexOf(0, from));
      if (RADIO.has(name)) lines.push(`${NEW_NAME[name] ?? name} ${elf.readUInt32LE(at + 4)} ${elf.readUInt32LE(at + 8)}`);
    }
  }
  return lines.some((l) => l.startsWith('esp_bt_controller_init ')) ? lines.join('\n') : '';
}

const ENDINGS = ["bootloader.bin", "partitions.bin", "bin", "elf"];

function esp32Program(dir, sketch, chip) {
  const [boot, partitions, app, elf] = ENDINGS.map((ending) => fs.readFileSync(path.join(dir, `${sketch}.${ending}`)));
  const flash = Buffer.alloc(APP + app.length, 0xff);
  boot.copy(flash, chip === 'esp32' ? 0x1000 : 0); // the newer chips boot from address 0
  partitions.copy(flash, PARTITIONS);
  app.copy(flash, APP);
  const radio = radioSymbols(elf);
  return flash.toString('base64') + (radio && `\n${Buffer.from(radio).toString('base64')}`);
}

module.exports = { esp32Program };
