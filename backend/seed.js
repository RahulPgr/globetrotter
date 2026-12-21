import crypto from "node:crypto";

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (typeof password !== "string" || !stored || !stored.startsWith("scrypt:"))
    return false;
  const [, salt, hash] = stored.split(":");
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  return (
    candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected)
  );
}

const img = (id) =>
  `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=1400&q=80`;

function d(offsetDays) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  // Format in local time: toISOString() is UTC and shifts the date back a
  // day for IST users in the early morning.
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

let seq = 0;
// Deterministic IDs: every serverless instance seeds identical IDs, so a
// trip ID from /api/discover always resolves for view/share/clone.
const id = (prefix) => `${prefix}_${++seq}`;

export function buildSeed() {
  seq = 0;
  const users = [
    {
      id: "user_organizer",
      name: "Aarav Mehta",
      email: "organizer@globetrotter.demo",
      avatarUrl: "",
      passwordHash: hashPassword("travel123"),
      createdAt: new Date().toISOString(),
    },
    {
      id: "user_collaborator",
      name: "Priya Shah",
      email: "collaborator@globetrotter.demo",
      avatarUrl: "",
      passwordHash: hashPassword("travel123"),
      createdAt: new Date().toISOString(),
    },
    {
      id: "user_explorer",
      name: "Kabir Singh",
      email: "explorer@globetrotter.demo",
      avatarUrl: "",
      passwordHash: hashPassword("travel123"),
      createdAt: new Date().toISOString(),
    },
  ];

  const trips = [];
  const stops = [];
  const activities = [];
  const members = [];
  const expenses = [];
  const packing = [];

  function addTrip(cfg) {
    const trip = {
      id: id("trip"),
      ownerId: cfg.ownerId || "user_organizer",
      title: cfg.title,
      description: cfg.description,
      cover: img(cfg.cover),
      startDate: d(cfg.startOffset),
      endDate: d(cfg.startOffset + cfg.days - 1),
      totalBudget: cfg.totalBudget,
      isPublic: cfg.isPublic !== false,
      season: cfg.season || "winter",
      tags: cfg.tags || [],
      clonedFrom: null,
      createdAt: new Date().toISOString(),
    };
    trips.push(trip);
    members.push({
      id: id("member"),
      tripId: trip.id,
      userId: trip.ownerId,
      email: users.find((u) => u.id === trip.ownerId).email,
      role: "owner",
      status: "active",
    });
    (cfg.members || []).forEach((m) => {
      const user = users.find((u) => u.id === m.userId);
      members.push({
        id: id("member"),
        tripId: trip.id,
        userId: m.userId,
        email: user.email,
        role: m.role,
        status: "active",
      });
    });
    cfg.stops.forEach((stop, i) => {
      const stopRow = {
        id: id("stop"),
        tripId: trip.id,
        cityName: stop.city,
        arrivalDate: d(cfg.startOffset + stop.from),
        departureDate: d(cfg.startOffset + stop.to),
        orderIndex: i,
        notes: stop.notes || "",
      };
      stops.push(stopRow);
      (stop.activities || []).forEach((a) => {
        activities.push({
          id: id("activity"),
          tripId: trip.id,
          stopId: stopRow.id,
          title: a[0],
          category: a[1],
          date: d(cfg.startOffset + a[2]),
          startTime: a[3],
          endTime: a[4],
          estimatedCost: a[5],
          actualCost: a[6] ?? null,
          votes: a[7] || [],
          suggestedBy: trip.ownerId,
          status: "confirmed",
        });
      });
    });
    (cfg.expenses || []).forEach((e) => {
      expenses.push({
        id: id("expense"),
        tripId: trip.id,
        title: e[0],
        category: e[1],
        amount: e[2],
        paidBy: e[3],
        splitAmong: e[4],
        date: d(cfg.startOffset),
      });
    });
    (cfg.packing || []).forEach((p, i) => {
      packing.push({
        id: id("pack"),
        tripId: trip.id,
        label: p,
        category: "Essentials",
        checked: i % 3 === 0,
        auto: true,
      });
    });
    return trip;
  }

  const ORG = "user_organizer";
  const COL = "user_collaborator";
  const EXP = "user_explorer";

  addTrip({
    title: "Royal Rajasthan Road Trip",
    description:
      "Ahmedabad to the Pink City via lake-city Udaipur — forts, thalis, sunset boat rides and one legendary highway dhaba crawl.",
    cover: "1477587458883-47145ed94245",
    startOffset: 21,
    days: 6,
    totalBudget: 42000,
    season: "winter",
    tags: ["road-trip", "heritage", "5-day"],
    members: [
      { userId: COL, role: "editor" },
      { userId: EXP, role: "viewer" },
    ],
    stops: [
      {
        city: "Ahmedabad",
        from: 0,
        to: 0,
        notes: "Kick-off + Sabarmati sunrise",
        activities: [
          [
            "Sabarmati Riverfront sunrise walk",
            "sightseeing",
            0,
            "06:30",
            "08:00",
            0,
            0,
          ],
          ["Drive to Udaipur (NH-48)", "transit", 0, "09:00", "14:30", 4200, 3950],
        ],
      },
      {
        city: "Udaipur",
        from: 0,
        to: 3,
        notes: "Lake Pichola golden hour",
        activities: [
          [
            "City Palace + Jagdish Temple",
            "sightseeing",
            1,
            "09:00",
            "13:00",
            1800,
            1650,
          ],
          [
            "Lake Pichola sunset boat ride",
            "activities",
            1,
            "17:00",
            "18:30",
            2400,
            null,
            [COL],
          ],
          ["Rooftop thali dinner", "food", 1, "20:00", "21:30", 2100, null],
          ["Sajjangarh Monsoon Palace", "sightseeing", 2, "10:00", "12:30", 1200, null],
          ["Heritage haveli stay (3 nights)", "stay", 0, "15:00", "23:59", 7600, 7200],
        ],
      },
      {
        city: "Jaipur",
        from: 3,
        to: 5,
        notes: "Pink City finale",
        activities: [
          ["Drive Udaipur → Jaipur", "transit", 3, "08:00", "14:00", 4800, null],
          ["Hawa Mahal + City Palace", "sightseeing", 4, "09:00", "13:00", 1500, null],
          [
            "Amber Fort jeep ride",
            "activities",
            4,
            "15:00",
            "18:00",
            2600,
            null,
            [COL, EXP],
          ],
          ["Johari Bazaar shopping", "activities", 5, "11:00", "14:00", 3000, null],
          [
            "Boutique stay near old city (2 nights)",
            "stay",
            3,
            "15:00",
            "23:59",
            8400,
            null,
          ],
        ],
      },
    ],
    expenses: [
      ["Fuel Ahmedabad → Udaipur", "transport", 3950, ORG, [ORG, COL, EXP]],
      ["Haveli stay advance", "stay", 7200, COL, [ORG, COL, EXP]],
      ["City Palace tickets", "activities", 1650, ORG, [ORG, COL, EXP]],
    ],
    packing: [
      "Driving licence + RC",
      "Sunglasses",
      "Light jacket",
      "Power bank",
      "Snacks for highway",
    ],
  });

  addTrip({
    title: "Goa Weekend Under ₹10K",
    description:
      "Two sunsets, one scooter, endless beach shacks. The legendary budget Goa plan that actually stays under ten thousand.",
    cover: "1512343879784-a960bf40e7f2",
    startOffset: 12,
    days: 3,
    totalBudget: 9800,
    season: "winter",
    tags: ["weekend", "beach", "under-10000"],
    ownerId: COL,
    members: [{ userId: ORG, role: "editor" }],
    stops: [
      {
        city: "North Goa",
        from: 0,
        to: 2,
        activities: [
          ["Baga beach shack lunch", "food", 0, "13:00", "15:00", 900, 850],
          [
            "Scooter rental pickup (2 days)",
            "transit",
            0,
            "09:30",
            "10:00",
            1200,
            1200,
          ],
          ["Anjuna flea market", "activities", 1, "11:00", "14:00", 1500, null],
          ["Chapora Fort sunset", "sightseeing", 1, "17:30", "19:00", 0, null, [ORG]],
          ["Beach hostel dorm (2 nights)", "stay", 0, "12:00", "23:59", 2400, 2400],
          ["Dudhsagar day trip share", "activities", 2, "07:00", "16:00", 1800, null],
        ],
      },
    ],
    expenses: [
      ["Hostel booking", "stay", 2400, COL, [ORG, COL]],
      ["Scooter + fuel", "transport", 1200, ORG, [ORG, COL]],
    ],
    packing: ["Swimwear", "Sunscreen SPF 50", "Flip-flops", "Waterproof phone pouch"],
  });

  addTrip({
    title: "Himachal Trek & Cafés",
    description:
      "Manali basecamp, Jogini waterfall trail, Old Manali cafés and a snow-point day. Built for first-time trekkers.",
    cover: "1506905925346-21bda4d32df4",
    startOffset: 35,
    days: 5,
    totalBudget: 26000,
    season: "winter",
    tags: ["trekking", "mountains", "5-day"],
    members: [{ userId: EXP, role: "editor" }],
    stops: [
      {
        city: "Manali",
        from: 0,
        to: 3,
        activities: [
          ["Old Manali café crawl", "food", 0, "16:00", "19:00", 1200, null],
          [
            "Jogini Waterfall trek",
            "activities",
            1,
            "08:00",
            "14:00",
            800,
            null,
            [EXP],
          ],
          [
            "Hadimba Temple + pine forest",
            "sightseeing",
            2,
            "10:00",
            "12:00",
            300,
            null,
          ],
          ["Riverside cottage (3 nights)", "stay", 0, "13:00", "23:59", 9000, null],
        ],
      },
      {
        city: "Solang Valley",
        from: 3,
        to: 4,
        activities: [
          ["Snow point + ropeway", "activities", 3, "09:00", "15:00", 3500, null],
          ["Cab Manali → Solang", "transit", 3, "08:00", "08:45", 2200, null],
          ["Mountain-view stay", "stay", 3, "16:00", "23:59", 4200, null],
        ],
      },
    ],
    packing: [
      "Trekking shoes",
      "Thermal layers",
      "Gloves + beanie",
      "Trekking pole",
      "Lip balm",
    ],
  });

  addTrip({
    title: "Kerala Backwaters Slow Trip",
    description:
      "Houseboat mornings in Alleppey, Fort Kochi art lanes and Munnar tea gardens. Slow travel, done right.",
    cover: "1602216056096-3b40cc0c9944",
    startOffset: 48,
    days: 5,
    totalBudget: 34000,
    season: "winter",
    tags: ["backwaters", "nature", "5-day"],
    ownerId: EXP,
    members: [{ userId: ORG, role: "viewer" }],
    stops: [
      {
        city: "Kochi",
        from: 0,
        to: 2,
        activities: [
          [
            "Fort Kochi Chinese fishing nets",
            "sightseeing",
            0,
            "17:00",
            "19:00",
            0,
            null,
          ],
          ["Kathakali evening show", "activities", 0, "19:30", "21:00", 700, null],
          ["Heritage homestay", "stay", 0, "12:00", "23:59", 3600, null],
        ],
      },
      {
        city: "Alleppey",
        from: 2,
        to: 3,
        activities: [
          [
            "Private houseboat (full day)",
            "activities",
            2,
            "11:00",
            "18:00",
            8500,
            null,
          ],
          ["Kerala sadhya on banana leaf", "food", 2, "18:30", "19:30", 600, null],
          ["Lakeside resort night", "stay", 2, "19:00", "23:59", 5200, null],
        ],
      },
      {
        city: "Munnar",
        from: 3,
        to: 4,
        activities: [
          ["Tea garden walk + museum", "sightseeing", 4, "09:00", "12:00", 900, null],
          ["Cab Alleppey → Munnar", "transit", 3, "08:00", "13:00", 3800, null],
        ],
      },
    ],
    packing: ["Mosquito repellent", "Cotton clothes", "Umbrella", "Camera"],
  });

  addTrip({
    title: "Gujarat Heritage Circuit",
    description:
      "Statue of Unity, Rann of Kutch white desert and Somnath temple run — Gujarat's greatest hits in four days.",
    cover: "1469854523086-cc02fe5d8800",
    startOffset: 28,
    days: 4,
    totalBudget: 22000,
    season: "winter",
    tags: ["heritage", "road-trip"],
    members: [{ userId: COL, role: "editor" }],
    stops: [
      {
        city: "Kevadia",
        from: 0,
        to: 2,
        activities: [
          [
            "Statue of Unity viewing gallery",
            "sightseeing",
            0,
            "10:00",
            "13:00",
            1600,
            1500,
          ],
          [
            "Valley of Flowers + laser show",
            "activities",
            0,
            "16:00",
            "20:00",
            800,
            null,
          ],
          ["Tent city stay", "stay", 0, "14:00", "23:59", 4800, 4800],
        ],
      },
      {
        city: "Rann of Kutch",
        from: 2,
        to: 3,
        activities: [
          ["White desert sunset", "sightseeing", 2, "17:00", "19:30", 500, null, [COL]],
          ["Folk music + Kutchi dinner", "food", 2, "20:00", "22:00", 1400, null],
          ["Bhuj handicraft villages", "activities", 3, "09:00", "13:00", 2000, null],
        ],
      },
    ],
    expenses: [["Tent city booking", "stay", 4800, ORG, [ORG, COL]]],
    packing: ["Warm shawl for desert night", "Torch", "Comfortable walking shoes"],
  });

  addTrip({
    title: "Mumbai → Pune Weekend Dash",
    description:
      "Marine Drive sunrise, Bandra cafés, expressway drive and Koregaon Park evenings. Two cities, one perfect weekend.",
    cover: "1570168007204-dfb528c6958f",
    startOffset: 9,
    days: 2,
    totalBudget: 12000,
    season: "winter",
    tags: ["weekend", "city", "road-trip"],
    ownerId: COL,
    stops: [
      {
        city: "Mumbai",
        from: 0,
        to: 1,
        activities: [
          ["Marine Drive sunrise", "sightseeing", 0, "06:30", "08:00", 0, 0],
          ["Bandra café brunch", "food", 0, "10:00", "12:00", 1600, null],
          ["Gateway + Colaba walk", "sightseeing", 0, "16:00", "19:00", 400, null],
        ],
      },
      {
        city: "Pune",
        from: 1,
        to: 1,
        activities: [
          ["Expressway drive to Pune", "transit", 1, "07:00", "11:00", 1800, null],
          ["Shaniwar Wada + FC Road", "sightseeing", 1, "12:00", "16:00", 500, null],
          ["Koregaon Park dinner", "food", 1, "20:00", "22:00", 2200, null],
        ],
      },
    ],
    packing: ["FASTag balance check", "Playlist downloaded", "Light jacket"],
  });

  addTrip({
    title: "My Secret Birthday Escape",
    description: "Private planning board — not published yet.",
    cover: "1500835556837-99ac94a94552",
    startOffset: 60,
    days: 3,
    totalBudget: 30000,
    isPublic: false,
    season: "summer",
    tags: ["private"],
    stops: [
      {
        city: "Goa",
        from: 0,
        to: 2,
        activities: [
          ["Beach villa check-in", "stay", 0, "14:00", "23:59", 12000, null],
        ],
      },
    ],
  });

  return {
    seedVersion: 4,
    users,
    sessions: [],
    trips,
    stops,
    activities,
    members,
    expenses,
    packing,
  };
}
