FROM mcr.microsoft.com/playwright/python:v1.49.1-noble
WORKDIR /app
RUN pip install --no-cache-dir fastapi uvicorn playwright
COPY server.py .
EXPOSE 8091
CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8091"]
