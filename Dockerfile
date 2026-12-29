FROM node:22-slim AS page
WORKDIR /src
COPY build.mjs ./
COPY client client
COPY local local
RUN node build.mjs

FROM ubuntu:24.04 AS build
RUN apt-get update && apt-get install -y --no-install-recommends clang lld ca-certificates curl git && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL -o /tmp/blood.tgz https://github.com/anomalyco/blood/releases/download/v0.0.26/blood-0.0.26-linux-x86_64.tar.gz \
 && echo "48d8559540831112ae35d5699db990eec5176566eee8e3ac29505fd34e62c1e6  /tmp/blood.tgz" | sha256sum -c - && mkdir /opt/blood && tar -xzf /tmp/blood.tgz -C /opt/blood && rm /tmp/blood.tgz
ENV PATH=/opt/blood:$PATH BLOOD_CPU=generic
WORKDIR /src
COPY . .
RUN blood test office && blood build office.main --release -o /agent-office

FROM ubuntu:24.04
RUN useradd --system office
WORKDIR /app
COPY --from=build /agent-office /app/agent-office
COPY --from=page /src/office/public /app/public
USER office
ENV OFFICE_PUBLIC=1
CMD ["/app/agent-office"]
