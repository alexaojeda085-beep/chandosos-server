const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

// ═══════════════════════════════════════
// ALMACÉN DE SALAS EN MEMORIA
// ═══════════════════════════════════════
const salas = {};

function generarCodigo() {
  return Math.random().toString(36).substring(2, 7).toUpperCase();
}

// ═══════════════════════════════════════
// RUTAS HTTP
// ═══════════════════════════════════════

// Verificar que el servidor funciona
app.get('/', (req, res) => {
  res.json({ 
    status: '🏠 Servidor La Casa de los Chandosos activo',
    salas: Object.keys(salas).length
  });
});

// ═══════════════════════════════════════
// EVENTOS SOCKET.IO
// ═══════════════════════════════════════
io.on('connection', (socket) => {
  console.log(`✅ Conectado: ${socket.id}`);

  // ── CREAR SALA (el anfitrión desde PC) ──
  socket.on('crear_sala', (data) => {
    const codigo = generarCodigo();
    salas[codigo] = {
      codigo,
      anfitrion: socket.id,
      jugadores: [],
      estado: 'esperando', // esperando | jugando | nominacion | votacion
      ronda: 1,
      eliminados: [],
      nominados: [],
      votos: {}
    };
    socket.join(codigo);
    socket.emit('sala_creada', { codigo });
    console.log(`🏠 Sala creada: ${codigo}`);
  });

  // ── UNIRSE A SALA (jugadores desde celular) ──
  socket.on('unirse_sala', (data) => {
    const { codigo, nombre, equipo, avatarId } = data;
    const sala = salas[codigo];

    if (!sala) {
      socket.emit('error_sala', { mensaje: 'Sala no encontrada' });
      return;
    }

    if (sala.jugadores.length >= 6) {
      socket.emit('error_sala', { mensaje: 'Sala llena (máximo 6 jugadores)' });
      return;
    }

    if (sala.estado !== 'esperando') {
      socket.emit('error_sala', { mensaje: 'El juego ya comenzó' });
      return;
    }

    const jugador = {
      id: socket.id,
      nombre,
      equipo,
      avatarId,
      x: equipo === 0 ? 100 : 800,
      y: 200 + sala.jugadores.length * 50,
      eliminado: false
    };

    sala.jugadores.push(jugador);
    socket.join(codigo);
    socket.data.codigo = codigo;
    socket.data.jugadorId = socket.id;

    // Confirmar al jugador
    socket.emit('unido_sala', { jugador, sala });

    // Notificar a todos en la sala
    io.to(codigo).emit('jugador_unido', { jugadores: sala.jugadores });

    console.log(`👤 ${nombre} se unió a sala ${codigo} (Equipo ${equipo === 0 ? 'Calma' : 'Tormenta'})`);
  });

  // ── MOVER JUGADOR ──
  socket.on('mover', (data) => {
    const { codigo, x, y } = data;
    const sala = salas[codigo];
    if (!sala) return;

    const jugador = sala.jugadores.find(j => j.id === socket.id);
    if (!jugador || jugador.eliminado) return;

    jugador.x = x;
    jugador.y = y;

    // Enviar posición a todos menos al que se movió
    socket.to(codigo).emit('jugador_movido', { id: socket.id, x, y });

    // Detectar si hay jugadores de ambos equipos en la sala de batalla
    const bz = { x: 295, y: 410, w: 310, h: 160 };
    const enBatalla = sala.jugadores.filter(j =>
      !j.eliminado &&
      j.x > bz.x && j.x < bz.x + bz.w &&
      j.y > bz.y && j.y < bz.y + bz.h
    );
    const calmaEnBatalla = enBatalla.some(j => j.equipo === 0);
    const tormentaEnBatalla = enBatalla.some(j => j.equipo === 1);

    if (calmaEnBatalla && tormentaEnBatalla && sala.estado === 'jugando') {
      io.to(codigo).emit('batalla_disponible');
    }
  });

  // ── INICIAR JUEGO (anfitrión) ──
  socket.on('iniciar_juego', (data) => {
    const { codigo } = data;
    const sala = salas[codigo];
    if (!sala || sala.anfitrion !== socket.id) return;

    sala.estado = 'jugando';
    io.to(codigo).emit('juego_iniciado', { jugadores: sala.jugadores });
    console.log(`🎮 Juego iniciado en sala ${codigo}`);
  });

  // ── INICIAR TRIVIA ──
  socket.on('iniciar_trivia', (data) => {
    const { codigo } = data;
    const sala = salas[codigo];
    if (!sala) return;

    sala.estado = 'trivia';
    io.to(codigo).emit('trivia_iniciada');
  });

  // ── RESULTADO TRIVIA ──
  socket.on('resultado_trivia', (data) => {
    const { codigo, equipoPerdedor } = data;
    const sala = salas[codigo];
    if (!sala) return;

    sala.estado = 'nominacion';
    sala.equipoPerdedor = equipoPerdedor;
    sala.nominados = [];
    sala.votos = {};

    io.to(codigo).emit('iniciar_nominacion', { equipoPerdedor });
  });

  // ── NOMINAR JUGADOR ──
  socket.on('nominar', (data) => {
    const { codigo, nominadoId } = data;
    const sala = salas[codigo];
    if (!sala) return;

    if (!sala.nominados.includes(nominadoId)) {
      sala.nominados.push(nominadoId);
    }

    // Cuando hay 2 nominados (uno por equipo), abrir votación
    if (sala.nominados.length >= 2) {
      sala.estado = 'votacion';
      const nominadosInfo = sala.nominados.map(id =>
        sala.jugadores.find(j => j.id === id)
      );
      io.to(codigo).emit('iniciar_votacion', { nominados: nominadosInfo });
      console.log(`🗳️ Votación iniciada en sala ${codigo}`);
    } else {
      io.to(codigo).emit('nominado_registrado', { nominados: sala.nominados });
    }
  });

  // ── VOTAR ──
  socket.on('votar', (data) => {
    const { codigo, votadoId } = data;
    const sala = salas[codigo];
    if (!sala || sala.estado !== 'votacion') return;

    // Cada socket solo vota una vez
    if (sala.votos[socket.id]) return;
    sala.votos[socket.id] = votadoId;

    const totalVotos = Object.keys(sala.votos).length;
    io.to(codigo).emit('voto_registrado', { totalVotos });

    console.log(`🗳️ Voto en sala ${codigo}: ${totalVotos} votos`);
  });

  // ── CERRAR VOTACIÓN (anfitrión decide cuándo termina) ──
  socket.on('cerrar_votacion', (data) => {
    const { codigo } = data;
    const sala = salas[codigo];
    if (!sala || sala.anfitrion !== socket.id) return;

    // Contar votos
    const conteo = {};
    sala.nominados.forEach(id => conteo[id] = 0);
    Object.values(sala.votos).forEach(votadoId => {
      if (conteo[votadoId] !== undefined) conteo[votadoId]++;
    });

    // Encontrar el más votado
    const eliminadoId = Object.entries(conteo)
      .sort((a, b) => b[1] - a[1])[0][0];

    const eliminadoJugador = sala.jugadores.find(j => j.id === eliminadoId);
    if (eliminadoJugador) eliminadoJugador.eliminado = true;

    sala.eliminados.push(eliminadoId);
    sala.estado = 'jugando';
    sala.ronda++;

    // Verificar ganador
    const calmaVivos = sala.jugadores.filter(j => j.equipo === 0 && !j.eliminado);
    const tormentaVivos = sala.jugadores.filter(j => j.equipo === 1 && !j.eliminado);

    if (calmaVivos.length === 0 || tormentaVivos.length === 0) {
      const ganador = calmaVivos.length > 0 ? 0 : 1;
      io.to(codigo).emit('juego_terminado', { ganador, jugadores: sala.jugadores });
    } else {
      io.to(codigo).emit('eliminacion_resultado', {
        eliminadoId,
        eliminadoNombre: eliminadoJugador?.nombre,
        conteo,
        jugadores: sala.jugadores,
        ronda: sala.ronda
      });
    }
  });

  // ── DESCONEXIÓN ──
  socket.on('disconnect', () => {
    console.log(`❌ Desconectado: ${socket.id}`);
    const codigo = socket.data.codigo;
    if (!codigo || !salas[codigo]) return;

    const sala = salas[codigo];
    sala.jugadores = sala.jugadores.filter(j => j.id !== socket.id);
    io.to(codigo).emit('jugador_salio', { id: socket.id, jugadores: sala.jugadores });

    // Si no quedan jugadores, eliminar sala
    if (sala.jugadores.length === 0 && sala.anfitrion !== socket.id) {
      delete salas[codigo];
      console.log(`🗑️ Sala ${codigo} eliminada`);
    }
  });
});

// ═══════════════════════════════════════
// INICIAR SERVIDOR
// ═══════════════════════════════════════
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🚀 Servidor corriendo en http://localhost:${PORT}`);
  console.log(`🏠 La Casa de los Chandosos — Backend listo`);
});