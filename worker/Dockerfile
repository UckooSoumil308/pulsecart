FROM python:3.12-slim

WORKDIR /app

RUN groupadd -r pulsecart && useradd -r -g pulsecart -m pulsecart
COPY --chown=pulsecart:pulsecart worker.py ./

USER pulsecart

CMD ["python", "-u", "worker.py"]
