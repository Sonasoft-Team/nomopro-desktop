// The question before a Nomo Sim program reaches a host (nomosim-net.js). Block is the default button, and
// what Escape and closing the box mean.
const BLOCK = 0, ALLOW = 1;
const TEXT = {
  en: {
    title: "Nomo Sim",
    message: (to) => `This program wants to connect to ${to}`,
    detail: "It can send data there, also data from the project and from this computer that was compiled into it. Allow it only if you trust this project and know this address.\n\nIf you block it, the program stays offline until you start it again.",
    buttons: ["Block", "Allow"],
  },
  id: {
    title: "Nomo Sim",
    message: (to) => `Program ini ingin terhubung ke ${to}`,
    detail: "Program dapat mengirim data ke sana, termasuk data dari proyek dan dari komputer ini yang ikut dikompilasi. Izinkan hanya jika Anda memercayai proyek ini dan mengenal alamatnya.\n\nJika diblokir, program tetap offline sampai dijalankan lagi.",
    buttons: ["Blokir", "Izinkan"],
  },
};

function nomosimNetQuestion({ host, port, signal, lang }) {
  const { title, message, detail, buttons } = TEXT[lang] || TEXT.en;
  return {
    type: "warning", title, message: message(port ? `${host} (port ${port})` : host), detail, buttons,
    defaultId: BLOCK, cancelId: BLOCK, noLink: true, signal,
  };
}

module.exports = { nomosimNetQuestion, BLOCK, ALLOW };
