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

  // ── CREAR SALA ──
  socket.on('crear_sala', (data) => {
    const codigo = generarCodigo();
    salas[codigo] = {
      codigo,
      anfitrion: socket.id,
      jugadores: [],
      estado: 'esperando',
      ronda: 1,
      eliminados: [],
      nominados: [],
      votos: {}
    };
    socket.join(codigo);
    socket.emit('sala_creada', { codigo });
    console.log(`🏠 Sala creada: ${codigo}`);
  });

  // ── PEDIR PERSONAJES OCUPADOS (antes de escoger personaje) ──
  socket.on('pedir_personajes', ({ codigo }) => {
    const sala = salas[codigo];
    if (!sala) {
      socket.emit('error_sala', { mensaje: '❌ Sala no encontrada. Verifica el código.' });
      return;
    }
    // El invitado hace join temporal para recibir updates en tiempo real
    socket.join(codigo);
    socket.data.codigoPendiente = codigo;
    const ids = sala.jugadores.map(j => j.avatarId).filter(id => id !== undefined && id !== null);
    socket.emit('personajes_ocupados', { ids });
    console.log(`🔍 Personajes pedidos para sala ${codigo}: [${ids}]`);
  });

  // ── UNIRSE A SALA ──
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

    // Verificar que el personaje no esté tomado
    const personajeTomado = sala.jugadores.some(j => j.avatarId === avatarId);
    if (personajeTomado) {
      socket.emit('error_sala', { mensaje: 'Ese personaje ya fue elegido por otro jugador' });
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

    socket.emit('unido_sala', { jugador, sala });
    io.to(codigo).emit('jugador_unido', { jugadores: sala.jugadores });

    // Notificar personajes ocupados actualizados a toda la sala
    const idsOcupados = sala.jugadores.map(j => j.avatarId);
    io.to(codigo).emit('personajes_ocupados', { ids: idsOcupados });

    console.log(`👤 ${nombre} se unió a sala ${codigo} (Equipo ${equipo === 0 ? 'Calma' : 'Tormenta'}) — Personaje ${avatarId}`);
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

    socket.to(codigo).emit('jugador_movido', { id: socket.id, x, y });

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

  // ── INICIAR JUEGO ──
  socket.on('iniciar_juego', (data) => {
    const { codigo } = data;
    const sala = salas[codigo];
    if (!sala || sala.anfitrion !== socket.id) return;

    sala.estado = 'jugando';
    io.to(codigo).emit('juego_iniciado', { jugadores: sala.jugadores });
    console.log(`🎮 Juego iniciado en sala ${codigo}`);
  });

  // ── NOMINACIÓN: voto por turno ──
  socket.on('voto_nominacion', (data) => {
    const { codigo, votoDos, votoUno } = data;
    const sala = salas[codigo];
    if (!sala) return;

    if (!sala.puntosNominacion) sala.puntosNominacion = {};
    sala.puntosNominacion[votoDos] = (sala.puntosNominacion[votoDos] || 0) + 2;
    sala.puntosNominacion[votoUno] = (sala.puntosNominacion[votoUno] || 0) + 1;
    sala.turnoNominacion = (sala.turnoNominacion || 0) + 1;

    const siguienteTurno = sala.turnoNominacion;
    io.to(codigo).emit('voto_nominacion_recibido', {
      puntos: sala.puntosNominacion,
      siguienteTurno
    });
    console.log(`🗳️ Voto nominación sala ${codigo}: turno ${siguienteTurno}`);
  });

  // ── VOTO PÚBLICO (1 hora) ──
  socket.on('voto_publico', (data) => {
    const { codigo, votadoId } = data;
    const sala = salas[codigo];
    if (!sala) return;

    if (!sala.votosPublicos) sala.votosPublicos = {};
    if (sala.votosPublicos[socket.id]) return; // Ya votó
    sala.votosPublicos[socket.id] = votadoId;

    const conteo = {};
    Object.values(sala.votosPublicos).forEach(id => {
      conteo[id] = (conteo[id] || 0) + 1;
    });

    io.to(codigo).emit('votacion_publica_resultado', { conteo });
    console.log(`📊 Voto público sala ${codigo}:`, conteo);
  });

  // ── CERRAR VOTACIÓN (anfitrión o timer) ──
  socket.on('cerrar_votacion_publica', (data) => {
    const { codigo } = data;
    const sala = salas[codigo];
    if (!sala) return;

    const conteo = {};
    Object.values(sala.votosPublicos || {}).forEach(id => {
      conteo[id] = (conteo[id] || 0) + 1;
    });

    const eliminadoId = Object.entries(conteo).sort((a,b) => b[1]-a[1])[0]?.[0];
    const eliminadoJugador = sala.jugadores.find(j => j.avatarId == eliminadoId);
    if (eliminadoJugador) eliminadoJugador.eliminado = true;

    io.to(codigo).emit('eliminacion_resultado', {
      eliminadoId,
      eliminadoNombre: eliminadoJugador?.nombre,
      conteo,
      jugadores: sala.jugadores
    });
    sala.votosPublicos = {};
    sala.puntosNominacion = {};
    sala.turnoNominacion = 0;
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

    if (sala.votos[socket.id]) return;
    sala.votos[socket.id] = votadoId;

    const totalVotos = Object.keys(sala.votos).length;
    io.to(codigo).emit('voto_registrado', { totalVotos });

    console.log(`🗳️ Voto en sala ${codigo}: ${totalVotos} votos`);
  });

  // ── CERRAR VOTACIÓN ──
  socket.on('cerrar_votacion', (data) => {
    const { codigo } = data;
    const sala = salas[codigo];
    if (!sala || sala.anfitrion !== socket.id) return;

    const conteo = {};
    sala.nominados.forEach(id => conteo[id] = 0);
    Object.values(sala.votos).forEach(votadoId => {
      if (conteo[votadoId] !== undefined) conteo[votadoId]++;
    });

    const eliminadoId = Object.entries(conteo)
      .sort((a, b) => b[1] - a[1])[0][0];

    const eliminadoJugador = sala.jugadores.find(j => j.id === eliminadoId);
    if (eliminadoJugador) eliminadoJugador.eliminado = true;

    sala.eliminados.push(eliminadoId);
    sala.estado = 'jugando';
    sala.ronda++;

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

    // Actualizar personajes disponibles
    const idsOcupados = sala.jugadores.map(j => j.avatarId);
    io.to(codigo).emit('personajes_ocupados', { ids: idsOcupados });

    if (sala.jugadores.length === 0) {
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